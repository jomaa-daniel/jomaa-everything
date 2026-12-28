const cameras = "/api/cameras";
const camera = (id) => cameras + "/" + encodeURIComponent(id);
export function cameraGateway(client) {
  const get = (path, options) => client.request(path, options);
  const post = (path, body, options) => client.request(path, { ...options, method: "POST", body });
  return {
    signIn: (body, options) => post("/api/login", body, options),
    signOut: (options) => post("/api/logout", {}, options),
    readSession: (options) => get("/api/session", options),
    readInventory: (options) => get(cameras, options),
    readHistory: (id, before, options) =>
      get(camera(id) + "/history" + (before === null ? "" : "?before=" + encodeURIComponent(before)), options),
    recordingUrl: (id, start, end) => `${camera(id)}/recordings/${start}/${end}/clip.mp4`,
  };
}
