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

export async function apiBlobUrl(url) {
  const res = await fetch("/api/" + url, {
    headers: {
      Authorization: "Bearer " + sessionStorage.getItem("token"),
    },
  });
  if (res.status === 401) {
    sessionStorage.clear();
    location.reload();
  }
  if (!res.ok) throw new Error("Snapshot load nahi hua");
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}