// Loading state for forms: when a form is sent, its main button says what is happening and
// cannot be pressed twice.
document.addEventListener('submit', (event) => {
  const button = event.target.querySelector('button[data-busy-label]');
  if (!button) return;
  button.dataset.label = button.textContent;
  button.textContent = button.dataset.busyLabel;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
});

// Coming back with the browser's back button must not leave the button stuck.
window.addEventListener('pageshow', () => {
  for (const button of document.querySelectorAll('button[data-busy-label][disabled]')) {
    button.textContent = button.dataset.label;
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
});

// Join and leave go through the JSON API (`/api/groups/...`) when JavaScript runs: the browser
// sends the request, shows the server's sentence if it says no, and opens the result page if
// it says yes. Without JavaScript, or if the request cannot be sent, the form posts as before.
const restore = (button) => {
  button.textContent = button.dataset.label;
  button.disabled = false;
  button.removeAttribute('aria-busy');
};

document.addEventListener('submit', async (event) => {
  const form = event.target;
  const { apiMethod, apiUrl, apiDone } = form.dataset;
  if (!apiMethod || !apiUrl || event.defaultPrevented) return;
  event.preventDefault();
  const button = form.querySelector('button[data-busy-label]');
  let res;
  try {
    res = await fetch(apiUrl, { method: apiMethod, headers: { Accept: 'application/json' } });
  } catch {
    form.submit(); // the network failed: let the ordinary form try
    return;
  }
  if (res.ok) {
    window.location.assign(apiDone);
    return;
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.location.assign('/signin');
    return;
  }
  let alert = form.parentElement.querySelector('.api-error');
  if (!alert) {
    alert = document.createElement('p');
    alert.className = 'message message-error api-error';
    alert.setAttribute('role', 'alert');
    form.before(alert);
  }
  alert.textContent = body.error || 'Something went wrong. Please try again.';
  if (button) restore(button);
});
