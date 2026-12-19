// Minimal preload for the isolated plugin execution context (plugin-context.js).
//
// This is the ENTIRE surface the context gets: it relays a plugin action to the
// main-process broker and sends the reply back. There is no `window.cozy`, no
// raw channel access exposed to any page, no Node.js. The page itself is blank
// and never runs plugin code; the relay lives here in the isolated world.
//
// Main accepts "plugin:broker" with a pluginId ONLY from this context's
// webContents, so the widgets renderer cannot forge a plugin-attributed call.

const { ipcRenderer } = require("electron");

ipcRenderer.on("plugin:run", async (_e, req) => {
  const id = req && req.id;
  let reply;
  try {
    const r = await ipcRenderer.invoke("plugin:broker", {
      pluginId: req.pluginId,
      action: req.action,
      params: req.params,
    });
    reply = { id, ...r };
  } catch (e) {
    reply = { id, ok: false, error: e && e.message ? e.message : String(e) };
  }
  ipcRenderer.send("plugin:done", reply);
});
