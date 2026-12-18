import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    // The Cloudflare plugin runs the React Router SSR build inside workerd
    // locally, so dev behaves exactly like production (D1/R2/Queue bindings
    // are emulated via Miniflare from wrangler.toml).
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    reactRouter(),
  ],
  // Resolves the `~/*` and `@server/*` aliases from tsconfig.json.
  resolve: { tsconfigPaths: true },
  server: {
    // Shopify embeds the app in an iframe served over HTTPS; when developing,
    // run a tunnel (cloudflared/ngrok) pointing at this port and set
    // SHOPIFY_APP_URL to the tunnel URL.
    port: 8080,
    allowedHosts: true,
  },
});
