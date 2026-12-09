(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var result = $("result");

  function say(text, bad) {
    result.textContent = text;
    result.className = bad ? "bad" : "";
  }

  function call(method, path, body) {
    var init = { method: method, headers: { "X-Cactus-Remote": "1" }, credentials: "same-origin" };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    return fetch(path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) { var err = new Error(data.error || ("Error " + res.status)); err.status = res.status; throw err; }
        return data;
      });
    });
  }

  function show(which) {
    $("pair").hidden = which !== "pair";
    $("control").hidden = which !== "control";
  }

  function loadOptions() {
    return call("GET", "/api/options").then(function (data) {
      var options = data.result || {};
      var sounds = options.sounds || [];
      var box = $("sounds");
      box.textContent = "";
      sounds.forEach(function (sound) {
        var button = document.createElement("button");
        button.type = "button";
        button.textContent = sound.name; // Text, nie Markup
        button.addEventListener("click", function () { run({ action: "sound", target: sound.id }, sound.name); });
        box.appendChild(button);
      });
      $("sounds-card").hidden = sounds.length === 0;
      $("stream-card").hidden = options.clipMarker !== true;
      $("nothing").hidden = sounds.length > 0 || options.clipMarker === true;
      show("control");
    });
  }

  var busy = false;
  function run(payload, label) {
    if (busy) return;
    busy = true;
    say("…");
    call("POST", "/api/action", payload).then(function () {
      say("Done: " + label);
    }).catch(function (err) {
      say(err.message, true);
      if (err.status === 401) show("pair");
    }).then(function () { busy = false; });
  }

  $("clip").addEventListener("click", function () { run({ action: "clip" }, "clip created"); });
  $("marker").addEventListener("click", function () { run({ action: "marker" }, "marker set"); });
  $("logout").addEventListener("click", function () {
    call("POST", "/api/logout").catch(function () {}).then(function () { say("Signed out."); show("pair"); });
  });
  $("pair-btn").addEventListener("click", function () { pair($("code").value); });
  $("code").addEventListener("keydown", function (e) { if (e.key === "Enter") pair($("code").value); });

  function pair(code) {
    code = (code || "").trim();
    if (!code) { say("Enter the code from the app.", true); return; }
    say("…");
    call("POST", "/api/pair", { code: code }).then(function () {
      say("");
      return loadOptions();
    }).catch(function (err) { say(err.message, true); });
  }

  // Der Code aus dem QR-Code steht im Fragment (geht nie an den Server) und wird sofort aus der Adresse entfernt.
  var match = /^#code=([A-Za-z0-9-]{1,16})$/.exec(window.location.hash);
  if (match) {
    history.replaceState(null, "", window.location.pathname);
    pair(match[1]);
  } else {
    loadOptions().catch(function () { show("pair"); });
  }
})();
