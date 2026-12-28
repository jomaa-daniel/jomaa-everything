const cameras = "/api/cameras";
const camera = (id) => cameras + "/" + encodeURIComponent(id);
export function cameraGateway({ login, logout, session, request: get }) {
  return {
    signIn: (credentials, { signal }) => login(credentials, signal),
    signOut: ({ signal }) => logout(signal),
    readSession: ({ signal }) => session(signal),
    readInventory: (options) => get(cameras, options),
    readHistory: (id, before, options) =>
      get(camera(id) + "/history" + (before === null ? "" : "?before=" + encodeURIComponent(before)), options),
    recordingUrl: (id, start, end) => `${camera(id)}/recordings/${start}/${end}/clip.mp4`,
  };
}
