// Review harness only. Not part of the shipped UI. External file, so the prototype pages
// run without inline script (R-P1-33 applies to the real /pair page).
// Features: theme toggle, isolated state view (#STATE-ID), local state transitions
// (data-goto), copy feedback, simulated /pair submit, manual address validation demo.
// No network request is made.
(function () {
  'use strict';
  var root = document.documentElement;
  var saved = null;
  try { saved = localStorage.getItem('proto-theme'); } catch (e) { /* storage blocked */ }
  root.setAttribute('data-theme', saved || 'dark');

  function ready(fn) {
    if (document.readyState !== 'loading') { fn(); } else { document.addEventListener('DOMContentLoaded', fn); }
  }

  ready(function () {
    var btn = document.getElementById('theme-toggle');
    if (btn) {
      btn.addEventListener('click', function () {
        var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        try { localStorage.setItem('proto-theme', next); } catch (e) { /* ignore */ }
      });
    }

    // Isolated view: u3-pair-page.html#F6 shows only the cell with id "F6".
    function applyHash() {
      var id = decodeURIComponent((location.hash || '').slice(1));
      var cells = document.querySelectorAll('.proto-cell');
      var target = id ? document.getElementById(id) : null;
      var solo = target && target.classList.contains('proto-cell');
      document.body.classList.toggle('isolated', !!solo);
      for (var i = 0; i < cells.length; i++) { cells[i].classList.toggle('solo', solo && cells[i] === target); }
    }
    window.addEventListener('hashchange', applyHash);
    applyHash();

    // Local transitions: a [data-goto="step"] button shows that [data-step] in its .flow.
    function show(flow, step) {
      var steps = flow.querySelectorAll(':scope > [data-step]');
      var shown = null;
      for (var i = 0; i < steps.length; i++) {
        var on = steps[i].getAttribute('data-step') === step;
        steps[i].hidden = !on;
        if (on) { shown = steps[i]; }
      }
      if (shown) {
        var f = shown.querySelector('[data-focus]') || shown.querySelector('[tabindex="-1"]');
        if (f) { f.focus(); }
      }
    }
    document.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-goto]');
      if (b) {
        var flow = b.closest('.flow');
        if (flow) { ev.preventDefault(); show(flow, b.getAttribute('data-goto')); }
        return;
      }
      var c = ev.target.closest('[data-copy]');
      if (c) {
        var old = c.textContent;
        c.textContent = 'Copied';
        setTimeout(function () { c.textContent = old; }, 2000);
      }
    });

    // Simulated /pair submit: preventDefault, clear the code at dispatch, F2, then the outcome.
    var forms = document.querySelectorAll('form[data-proto-pair]');
    for (var k = 0; k < forms.length; k++) {
      forms[k].addEventListener('submit', function (ev) {
        ev.preventDefault();
        var form = ev.currentTarget;
        var code = form.querySelector('[data-code]');
        var submit = form.querySelector('[type="submit"]');
        var msg = form.querySelector('[data-outcome-msg]');
        var status = form.querySelector('[data-busy-status]');
        var label = submit.textContent;
        code.value = '';
        var fields = form.querySelectorAll('input, button');
        for (var j = 0; j < fields.length; j++) { fields[j].disabled = true; }
        submit.textContent = 'Checking...';
        if (status) { status.textContent = 'Checking the code'; }
        setTimeout(function () {
          for (var j2 = 0; j2 < fields.length; j2++) { fields[j2].disabled = false; }
          submit.textContent = label;
          if (status) { status.textContent = ''; }
          if (msg) {
            msg.textContent = form.getAttribute('data-outcome-text') || 'Code not accepted. Ask for a new code on the desktop.';
            msg.hidden = false;
            code.setAttribute('aria-invalid', 'true');
          }
          code.focus();
        }, 700);
      });
    }

    // Manual address demo (U1 S4): validate, show canonical origin, bind and reset checkbox.
    var RULES = [
      [/^(?!https:\/\/)/, 'Use an address that starts with https://.'],
      [/^https:\/\/[^/?#]*@/, 'Remove the part before @.'],
      [/^https:\/\/(\[|\d+\.\d+\.\d+\.\d+)/, 'Use the Tailscale name, not an IP address.'],
      [/^https:\/\/[^/?#:]*[A-Z]/, 'Use lowercase letters only.'],
      [/^https:\/\/[^/?#:]*\.(:|$|[/?#])/, 'Remove the dot at the end of the name.'],
      [/^https:\/\/(?![a-z0-9-]+(\.[a-z0-9-]+)+(:|$|[/?#]))/, 'Use a name with at least two parts, like my-laptop.tail1234.ts.net.'],
      [/^https:\/\/[^/?#]+[/?#]./, 'Remove everything after the port.']
    ];
    var groups = document.querySelectorAll('[data-origin-group]');
    for (var g = 0; g < groups.length; g++) { bindOrigin(groups[g]); }
    function bindOrigin(grp) {
      var input = grp.querySelector('[data-origin]');
      var err = grp.querySelector('[data-origin-error]');
      var canon = grp.querySelector('[data-origin-canon]');
      var box = grp.querySelector('[data-origin-box]');
      var boxText = grp.querySelector('[data-origin-box-text]');
      var confirm = grp.querySelector('[data-origin-confirm]');
      var valid = null;
      function validate() {
        var v = input.value.trim().replace(/\/$/, '');
        var bad = null;
        for (var r = 0; r < RULES.length && !bad; r++) { if (RULES[r][0].test(v)) { bad = RULES[r][1]; } }
        var m = /^https:\/\/([a-z0-9.-]+)(?::(\d+))?$/.exec(v);
        if (!bad && !m) { bad = 'Remove everything after the port.'; }
        if (!bad && m[2] && (+m[2] < 1 || +m[2] > 65535)) { bad = 'Use a port from 1 to 65535.'; }
        if (bad) {
          valid = null;
          err.textContent = bad; err.hidden = false; input.setAttribute('aria-invalid', 'true');
          canon.hidden = true;
        } else {
          var port = m[2] ? +m[2] : 443;
          valid = { host: m[1], port: port, origin: 'https://' + m[1] + (port === 443 ? '' : ':' + port) };
          err.hidden = true; input.removeAttribute('aria-invalid');
          canon.textContent = 'Ptah will use: ' + valid.origin; canon.hidden = false;
          boxText.textContent = 'Port ' + port + ' on ' + valid.host + ' serves only Ptah. I will not serve other content there while devices are paired.';
        }
        box.disabled = !valid;
        sync();
      }
      function sync() { confirm.disabled = !(valid && box.checked); }
      input.addEventListener('input', function () { box.checked = false; box.disabled = true; valid = null; canon.hidden = true; sync(); });
      input.addEventListener('blur', validate);
      box.addEventListener('change', sync);
      if (input.value) { validate(); } // prefilled from Tailscale (S4M)
    }
  });
})();
