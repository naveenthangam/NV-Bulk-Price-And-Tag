import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
  future: {
    // Required by @cloudflare/vite-plugin to run the SSR bundle in workerd.
    v8_viteEnvironmentApi: true,
  },
} satisfies Config;
