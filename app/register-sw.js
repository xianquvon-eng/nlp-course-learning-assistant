if ("serviceWorker" in navigator && /^https?:$/.test(window.location.protocol)) {
  navigator.serviceWorker.register("./sw.js", {scope: "./", updateViaCache: "none"}).catch(() => {
    // Practice remains available in browsers that block local caching.
  });
}
