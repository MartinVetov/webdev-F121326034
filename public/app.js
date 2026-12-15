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

// Toasts: a confirmation goes away by itself after a few seconds, or with its close button.
// It stays while the pointer or the keyboard is on it.
for (const toast of document.querySelectorAll('.toast')) {
  const close = toast.querySelector('.toast-close');
  const remove = () => {
    toast.classList.add('is-leaving');
    setTimeout(() => toast.parentElement?.remove(), 200);
  };
  close.hidden = false;
  close.addEventListener('click', remove);
  let timer = setTimeout(remove, 6000);
  const hold = () => clearTimeout(timer);
  const resume = () => { timer = setTimeout(remove, 3000); };
  toast.addEventListener('mouseenter', hold);
  toast.addEventListener('mouseleave', resume);
  toast.addEventListener('focusin', hold);
  toast.addEventListener('focusout', resume);
}

// Form checks in the page's own words, under each field, instead of the browser's pop-ups.
// The server checks everything again; without JavaScript the browser's own checks still apply.
const labelOf = (field) => (field.labels?.[0]?.textContent ?? field.name).replace(/\(optional\)/i, '').trim();

// What to say when a required field is empty, in the words people use.
const MISSING = {
  displayName: 'Enter your name',
  email: 'Enter your email address',
  password: 'Enter your password',
  title: 'Enter a title for the group',
  capacity: 'Enter how many places the group has',
  startsAt: 'Choose a date and a time',
  durationMinutes: 'Enter how long the session is, in minutes',
  location: 'Enter where the group will meet',
};

function messageFor(field) {
  const v = field.validity;
  const label = labelOf(field);
  if (v.valueMissing) return MISSING[field.name] ?? `Enter ${label.toLowerCase()}`;
  if (v.typeMismatch && field.type === 'email') return 'Enter a valid email address, like name@example.com';
  if (v.badInput) return field.type === 'number' ? 'Enter a whole number' : `Check ${label.toLowerCase()}`;
  if (v.tooShort) return `${label} must be at least ${field.minLength} characters`;
  if (v.tooLong) return `${label} must be ${field.maxLength} characters or fewer`;
  if (v.rangeUnderflow || v.rangeOverflow) return `${label} must be from ${field.min} to ${field.max}`;
  if (v.stepMismatch) return `${label} must be a whole number`;
  return `Check ${label.toLowerCase()}`;
}

function showError(field, message) {
  const id = `${field.id}-error`;
  let error = document.getElementById(id);
  if (!error) {
    error = document.createElement('p');
    error.id = id;
    error.className = 'field-error';
    field.after(error);
  }
  error.textContent = message;
  field.setAttribute('aria-invalid', 'true');
  const described = new Set((field.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean));
  described.add(id);
  field.setAttribute('aria-describedby', [...described].join(' '));
}

function clearError(field) {
  document.getElementById(`${field.id}-error`)?.remove();
  field.removeAttribute('aria-invalid');
  const rest = (field.getAttribute('aria-describedby') ?? '').split(' ').filter((x) => x && x !== `${field.id}-error`);
  if (rest.length) field.setAttribute('aria-describedby', rest.join(' '));
  else field.removeAttribute('aria-describedby');
}

for (const form of document.querySelectorAll('form')) {
  if (form.querySelector('input:not([type=hidden]), textarea')) form.noValidate = true;
}

// Runs before the other submit handlers (capture), so an invalid form never shows "Saving…".
document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!form.noValidate) return;
  const fields = [...form.querySelectorAll('input:not([type=hidden]), textarea')].filter((f) => f.id);
  const bad = fields.filter((f) => !f.checkValidity());
  for (const field of fields) if (!bad.includes(field)) clearError(field);
  if (bad.length === 0) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  for (const field of bad) showError(field, messageFor(field));
  bad[0].focus();
}, true);

// Once a field has been marked, check it again as the person fixes it.
document.addEventListener('input', (event) => {
  const field = event.target;
  if (field.getAttribute?.('aria-invalid') !== 'true') return;
  if (field.checkValidity()) clearError(field);
});
