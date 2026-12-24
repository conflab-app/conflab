// The two AIs a person can choose from, and how data says which one wrote something: `tool:
// 'chatgpt'` for ChatGPT, nothing at all for Claude. Shared data is written by other people too, so
// any other value reads as Claude, and it only ever picks one of these two names. No I/O.
export const TOOLS = ['claude', 'chatgpt'];

export const toolOf = (v) => (v === 'chatgpt' ? 'chatgpt' : 'claude');
export const toolName = (v) => (toolOf(v) === 'chatgpt' ? 'ChatGPT' : 'Claude');
export const toolMark = (v) => (toolOf(v) === 'chatgpt' ? { tool: 'chatgpt' } : {});
