// The screen the person is on, as the panel sends it with each request: the screen's name and,
// on a project page or a Projects list filtered to one client, that record's id. The server
// checks the ids and reads the names itself.

export type Screen = { route: string; projectId?: string; clientId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function screenOf(pathname: string, search: string, slug: string): Screen {
  const rest = pathname.startsWith(`/w/${slug}/`) ? pathname.slice(`/w/${slug}/`.length) : "";
  const [first = "time", second] = rest.split("/");
  if (first === "projects" && second && UUID.test(second)) return { route: "project", projectId: second };
  const client = new URLSearchParams(search).get("client");
  if (first === "projects" && client && UUID.test(client)) return { route: "projects", clientId: client };
  return { route: first };
}
