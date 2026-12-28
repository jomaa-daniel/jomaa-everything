import { artworks } from "./artworks.js";
import gestures from "./gallery.json" with { type: "json" };
import { Lightbox, setArtwork } from "./lightbox.js";

function series(works) {
  const groups = new Map();
  for (const work of works) {
    if (!groups.has(work.series)) groups.set(work.series, []);
    groups.get(work.series).push(work);
  }
  return [
    { label: "All", works },
    ...Array.from(groups, ([label, works]) => ({ label, works })),
  ];
}

function thumbnail(art, open) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", `View ${art.title}, ${art.year}`);
  const image = document.createElement("img");
  image.width = art.width;
  image.height = art.height;
  image.loading = "lazy";
  image.decoding = "async";
  setArtwork(image, art);
  const caption = document.createElement("span");
  caption.className = "caption";
  caption.textContent = `${art.title} · ${art.year}`;
  button.append(image, caption);
  button.addEventListener("click", open);
  item.append(button);
  return item;
}

function mountGallery(filters, gallery, lightbox, groups) {
  const controls = new Map();
  function select(group) {
    for (const [choice, button] of controls) {
      button.setAttribute("aria-pressed", String(choice === group));
    }
    gallery.replaceChildren(
      ...group.works.map((art, index) =>
        thumbnail(art, () => lightbox.open(group.works, index)),
      ),
    );
  }

  for (const group of groups) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = group.label;
    button.addEventListener("click", () => select(group));
    controls.set(group, button);
    filters.append(button);
  }
  select(groups[0]);
}

mountGallery(
  document.querySelector(".filters"),
  document.querySelector(".gallery"),
  new Lightbox(document.querySelector(".lightbox"), gestures),
  series(artworks),
);
document.querySelector(".year").textContent = String(new Date().getFullYear());
