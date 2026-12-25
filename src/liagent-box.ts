// The small standalone bundle (dist/liagent-box.js): the box, its hub client,
// the action helpers and the shared protocol. For import() from a URL, where
// nothing is tree-shaken. The mic and the voice are their own files
// (liagent-mic.js, liagent-voice.js); liagent.js has everything in one.
//
//   const { defineChatBox, connectHub } = await import("https://…/liagent-box.js");
//   defineChatBox();

export {
  ChatBox,
  defineChatBox,
  memoryFiles,
  fileAction,
  mediaAction,
  pageSelection,
  selectionAction,
} from "./box.ts";
export { connectHub } from "./client.ts";
export * from "./protocol.ts";
