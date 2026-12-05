// Maps Herdr's built-in module names to the stubs:
//   node --import ./tests/node/register.mjs --test tests/node/
import * as nodeModule from "node:module";

const STUBS = {
  herdr: new URL("./stubs/herdr.mjs", import.meta.url).href,
  "gpui-kit": new URL("./stubs/gpui.mjs", import.meta.url).href,
  "gpui-base": new URL("./stubs/gpui.mjs", import.meta.url).href,
};

if (typeof nodeModule.registerHooks === "function") {
  // Node 22.15+ / 23.5+: in-thread hooks.
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      return Object.hasOwn(STUBS, specifier) ? { url: STUBS[specifier], shortCircuit: true } : next(specifier, context);
    },
  });
} else {
  // Node 18.19+ / 20.6+: loader thread.
  nodeModule.register(new URL("./loader.mjs", import.meta.url));
}
