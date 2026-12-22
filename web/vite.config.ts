import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { nitro } from "nitro/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  server: { host: "127.0.0.1", port: 5173 },
  resolve: { tsconfigPaths: true },
  // The preview cards (src/server/card/render.tsx) build in resvg's engine with `?inline`, which needs .wasm counted as an asset.
  assetsInclude: ["**/*.wasm"],
  plugins: [
    tailwindcss(),
    tanstackStart(),
    nitro({
      vercel: {
        // The keeper (src/server/flywheel.ts), ten minutes past every hour: it burns a little each time, and on the first
        // run of a KST day, at 00:10, it also sweeps the fees and pays the day that just closed. RUN_MINUTE in
        // src/lib/chimi/flywheel-rules.ts says the same. Vercel's free plan takes no more than one run a day.
        config: { crons: [{ path: "/api/keeper/flywheel", schedule: "10 * * * *" }] },
        functions: { maxDuration: 60 },
      },
    }),
    viteReact(),
  ],
});
