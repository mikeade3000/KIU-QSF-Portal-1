// Copies the shared page (../index.html) into public/ for Cloudflare to serve.
import { mkdirSync, copyFileSync } from 'node:fs';
mkdirSync(new URL('./public/', import.meta.url), { recursive: true });
copyFileSync(new URL('../index.html', import.meta.url), new URL('./public/index.html', import.meta.url));
console.log('Copied ../index.html -> public/index.html');
