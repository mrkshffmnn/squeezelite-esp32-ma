import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// The firmware only routes /css/*, /js/*, /icons* and /favicon* to the static
// resource handler (see wifi_manager_http_server.c), so assets have to land in
// js/ and css/ rather than Vite's default assets/ directory.
//
// Everything is inlined into a single JS and a single CSS file on purpose: each
// emitted file costs a resource table entry, a target_add_binary_data() line and
// a separate HTTP round trip on a device serving over SoftAP.
export default defineConfig({
  plugins: [preact()],
  build: {
    target: 'es2020',
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 4096,
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: 'js/index.[hash].js',
        assetFileNames: (info) => {
          const name = info.names?.[0] ?? '';
          if (name.endsWith('.css')) return 'css/index.[hash].css';
          return 'js/[name].[hash][extname]';
        },
      },
    },
  },
  server: {
    // `npm run dev` serves the mock payloads so the UI can be developed with no
    // hardware attached. Point at a real device instead with:
    //   VITE_DEVICE=http://192.168.1.42 npm run dev
    proxy: process.env.VITE_DEVICE
      ? {
          '^/(ap|scan|config|status|messages|diag|commands|connect|reboot|reboot_ota|recovery|flash)\\.json':
            { target: process.env.VITE_DEVICE, changeOrigin: true },
        }
      : undefined,
  },
});
