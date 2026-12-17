import tailwindcss from "@tailwindcss/vite";

export default {
  plugins: [tailwindcss()],
  // Pre-bundling rewrites unkernel's new URL(..., import.meta.url) asset and worker paths, so the kernel cannot find them.
  optimizeDeps: { exclude: ["unkernel"] },
  server: { port: 5173, strictPort: true },
  build: {
    assetsDir: "_demoer/assets",
    rolldownOptions: { input: ["index.html", "_demoer/index.html"] },
  },
};
