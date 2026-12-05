const STUBS = {
  herdr: new URL("./stubs/herdr.mjs", import.meta.url).href,
  "gpui-kit": new URL("./stubs/gpui.mjs", import.meta.url).href,
  "gpui-base": new URL("./stubs/gpui.mjs", import.meta.url).href,
};
export async function resolve(specifier, context, next) {
  if (Object.hasOwn(STUBS, specifier)) return { url: STUBS[specifier], shortCircuit: true };
  return next(specifier, context);
}
