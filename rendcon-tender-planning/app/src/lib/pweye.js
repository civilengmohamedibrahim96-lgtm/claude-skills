// Show / hide toggle (eye button) on every password field in the app.
// It only reveals what the person is typing in that field; no stored password is ever shown.
const EYE = '<svg class="i" aria-hidden="true" focusable="false"><use href="#i-eye"/></svg>';
const EYE_OFF = '<svg class="i" aria-hidden="true" focusable="false"><use href="#i-eye-off"/></svg>';

function setShown(input, btn, shown) {
  input.type = shown ? 'text' : 'password';
  btn.innerHTML = shown ? EYE_OFF : EYE;
  btn.setAttribute('aria-pressed', String(shown));
  btn.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
  btn.title = shown ? 'Hide password' : 'Show password';
}

/** Wraps one password input with an eye button. Safe to call twice. */
export function addEye(input) {
  if (!input || input.dataset.eye) return;
  input.dataset.eye = '1';
  const wrap = document.createElement('span');
  wrap.className = 'pw-wrap';
  input.replaceWith(wrap);
  wrap.appendChild(input);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pw-eye';
  wrap.appendChild(btn);
  setShown(input, btn, false);
  btn.addEventListener('mousedown', (e) => e.preventDefault());   // keep the caret in the field
  btn.addEventListener('click', () => { setShown(input, btn, input.type === 'password'); input.focus(); });
  // never leave a password readable in a form that gets submitted or saved by the browser
  const form = input.form;
  if (form && !form.dataset.eyeReset) {
    form.dataset.eyeReset = '1';
    form.addEventListener('submit', () => {
      form.querySelectorAll('.pw-wrap').forEach((w) => {
        const i = w.querySelector('input'), b = w.querySelector('.pw-eye');
        if (i && b && i.type === 'text') setShown(i, b, false);
      });
    }, true);
  }
}

/** Adds eyes to the password fields under root now and to every one added later. */
export function watchPasswordFields(root = document.body) {
  root.querySelectorAll('input[type="password"]').forEach(addEye);
  new MutationObserver((list) => {
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches('input[type="password"]')) addEye(n);
        else n.querySelectorAll('input[type="password"]').forEach(addEye);
      }
    }
  }).observe(root, { childList: true, subtree: true });
}
