declare module "@demo/demo.json" {
  const demo: import("./lib/config").DemoConfig;
  export default demo;
}

/** The name of the demo in demos/ being served or built. */
declare const __DEMO__: string;
