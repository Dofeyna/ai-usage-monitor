// Stand-in for "gpui-kit" and "gpui-base": element builders are inert chains.
const chain = () => new Proxy(function () {}, { get: () => chain(), apply: () => chain() });
export class View {}
export const div = chain;
export const svg = chain;
export const v_flex = chain;
export const h_flex = chain;
export const HoverCard = chain();
export const Input = chain();
export const InputState = { new: () => { let v = ""; return { value: () => v, set_value: (x) => { v = x; } }; } };
