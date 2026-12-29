export async function api(url, body) {
  const res = await fetch("/api/" + url, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + sessionStorage.getItem("token"),
    },
    body: body && JSON.stringify(body),
  });
  if (res.status === 401 && url !== "login") {
    sessionStorage.clear();
    location.reload();
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request fail hui");
  return data;
}