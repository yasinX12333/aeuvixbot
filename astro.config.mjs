import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: 'https://bot.aeuvix.xyz',
  output: 'server',
  session: false,
  adapter: cloudflare({
    imageService: 'passthrough',
  }),
  vite: {
    plugins: [tailwindcss()],
    build: {
      // Keep every hoisted script as an external hashed /_astro/*.js file so
      // the control-plane CSP never needs an inline hash or nonce.
      assetsInlineLimit: 0,
    },
  },
});
