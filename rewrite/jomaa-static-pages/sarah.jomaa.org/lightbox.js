export function setArtwork(image, art) {
  image.src = `images/${art.file}`;
  image.alt = `${art.title}: ${art.description}`;
}

export class Lightbox {
  #dialog;
  #works = [];
  #index = 0;

  constructor(dialog, { swipeDistancePixels }) {
    this.#dialog = dialog;
    const previous = () => this.#show(this.#index - 1);
    const next = () => this.#show(this.#index + 1);
    dialog
      .querySelector(".close")
      .addEventListener("click", () => dialog.close());
    dialog.querySelector(".prev").addEventListener("click", previous);
    dialog.querySelector(".next").addEventListener("click", next);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") previous();
      if (event.key === "ArrowRight") next();
    });

    let start = null;
    dialog.addEventListener(
      "touchstart",
      (event) => {
        start = event.touches[0].clientX;
      },
      { passive: true },
    );
    dialog.addEventListener("touchcancel", () => {
      start = null;
    });
    dialog.addEventListener("touchend", (event) => {
      if (start === null) return;
      const delta = event.changedTouches[0].clientX - start;
      start = null;
      if (delta < -swipeDistancePixels) next();
      if (delta > swipeDistancePixels) previous();
    });
  }

  open(works, index) {
    this.#works = works;
    this.#show(index);
    this.#dialog.showModal();
  }

  #show(index) {
    const count = this.#works.length;
    this.#index = (index + count) % count;
    const art = this.#works[this.#index];
    setArtwork(this.#dialog.querySelector("img"), art);
    this.#dialog.querySelector("h3").textContent = art.title;
    this.#dialog.querySelector(".meta").textContent =
      `${art.year} · ${art.medium} · ${art.size}`;
    this.#dialog.querySelector(".description").textContent = art.description;
  }
}
