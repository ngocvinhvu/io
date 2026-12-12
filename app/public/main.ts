interface Note {
  id: string;
  text: string;
  createdAt: string;
}

const list = document.getElementById("list")!;
const input = document.getElementById("text") as HTMLInputElement;

async function load() {
  const notes: Note[] = await (await fetch("/api/notes")).json();
  list.replaceChildren(
    ...notes.map((n) => {
      const li = document.createElement("li");
      li.textContent = n.text;
      const del = document.createElement("button");
      del.textContent = "×";
      del.title = "Delete";
      del.onclick = async () => {
        await fetch(`/api/notes/${n.id}`, { method: "DELETE" });
        load();
      };
      li.append(del);
      return li;
    }),
  );
}

document.getElementById("form")!.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  await fetch("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  input.value = "";
  load();
});

load();
