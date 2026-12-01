// Loading state for forms: when a form is sent, its main button says what is happening and
// cannot be pressed twice. The server answers with a new page, so nothing else is needed.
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
