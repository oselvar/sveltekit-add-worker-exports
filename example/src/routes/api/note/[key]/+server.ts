import { env } from 'cloudflare:workers';
import type { RequestHandler } from './$types';

// Writes an R2 object that EchoDO reads back (`/note <key>`). In dev, this
// route runs in Vite against the platform proxy while EchoDO runs in the
// sidecar, so this checks that they share local state.
export const POST: RequestHandler = async ({ params, request }) => {
	await env.NOTES.put(params.key, await request.text());
	return new Response('ok');
};
