import { DurableObject } from 'cloudflare:workers';

// banner.frag is covered by the user-defined `**/*.frag` Text rule in
// wrangler.jsonc; greeting.sql by wrangler's default `**/*.sql` Text rule.
// Both import as strings in dev (wrangler sidecar) and build (plugin's
// esbuild pass) alike.
// See https://github.com/oselvar/sveltekit-add-worker-exports/issues/8
import bannerFrag from './banner.frag';
import greetingSql from './greeting.sql';

type Attachment = { roomName: string };

export class EchoDO extends DurableObject<Env> {
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get('Upgrade') !== 'websocket') {
			return new Response('Expected WebSocket', { status: 426 });
		}

		const match = new URL(request.url).pathname.match(/^\/ws\/(.+)$/);
		const roomName = match?.[1] ?? 'default';

		const pair = new WebSocketPair();
		this.ctx.acceptWebSocket(pair[1]);
		pair[1].serializeAttachment({ roomName } satisfies Attachment);
		return new Response(null, { status: 101, webSocket: pair[0] });
	}

	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		const { roomName } = (ws.deserializeAttachment() as Attachment | null) ?? {
			roomName: 'default'
		};
		const preview = typeof message === 'string' ? message : `<${message.byteLength} bytes>`;
		console.log(`[${roomName}] message: ${preview}`);

		if (message === '/sql') {
			ws.send(greetingSql);
			return;
		}
		if (message === '/frag') {
			ws.send(bannerFrag);
			return;
		}
		// `/note <key>` reads an R2 object that a +server.ts route wrote.
		if (typeof message === 'string' && message.startsWith('/note ')) {
			const object = await this.env.NOTES.get(message.slice('/note '.length));
			ws.send(object ? await object.text() : '<no note>');
			return;
		}

		for (const client of this.ctx.getWebSockets()) {
			client.send(message);
		}

		if (typeof message === 'string') {
			await this.env.BOT_WORKFLOW.create({
				params: { roomName, userMessage: message }
			});
		}
	}

	async webSocketClose(ws: WebSocket): Promise<void> {
		ws.close();
	}

	async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
		console.error(`WebSocket error: ${error instanceof Error ? error.message : String(error)}`);
		ws.close();
	}

	// Called by BotWorkflow to broadcast the bot's reply
	async replyAsBot(message: string): Promise<void> {
		for (const client of this.ctx.getWebSockets()) {
			client.send(`🤖 ${message}`);
		}
	}
}
