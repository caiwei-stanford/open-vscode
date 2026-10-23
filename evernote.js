// Turn the part of the link after "#" into an evernote:///view/ URL that opens a note in the Evernote app on this
// computer, or null if the fragment is not a plausible note path.
// The fragment is a note's internal link without its "evernote:///view/": the numbers and ids of Evernote's own
// Copy Internal Link, such as 12345678/s123/<note id>/<note id>. Only letters, digits, "_", "-" and "/" are
// accepted, so the URL this builds can never leave the evernote:///view/ path.
function noteUrl(hash) {
  var path;
  try {
    path = decodeURIComponent(hash.replace(/^#/, ""));
  } catch (e) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\/?$/.test(path)) {
    return null;
  }
  return "evernote:///view/" + path;
}

if (typeof module !== "undefined") {
  module.exports = noteUrl;
} else {
  (function () {
    var target = noteUrl(location.hash);
    if (!target) {
      return;
    }
    var msg = document.getElementById("msg");
    msg.textContent = "Opening the note in Evernote. Your browser may ask whether to open the Evernote app first. If nothing happens, use the button below.";
    var go = document.getElementById("go");
    go.href = target;
    go.hidden = false;
    location.href = target;
  })();
}
