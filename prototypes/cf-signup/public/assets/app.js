// Local prototype only: a link back to the map, centred on the page's place.
const main = document.querySelector("main[data-map-preview-city]");
if (main) {
  const [lat, lon] = main.dataset.mapPreviewCity.split(",");
  const a = Object.assign(document.createElement("a"), { href: `/?at=${lat},${lon}`, className: "back", textContent: `← map (preview zoom ${main.dataset.mapPreviewCity.split(",")[2] ?? "?"})` });
  main.prepend(a);
}
