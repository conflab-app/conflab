// The "Conflab stopped" page, shown in a project window when its Conflab has ended by
// itself. The window has no bridge to the app: clicking "Start again" moves to
// #start-again, and the app, which watches this window's address, starts Conflab again.
const query = new URLSearchParams(window.location.search);
const project = query.get('project');
const reason = query.get('reason');

if (project) document.getElementById('heading').textContent = `Conflab stopped for ${project}`;
const reasonEl = document.getElementById('reason');
reasonEl.textContent = reason ?? '';
reasonEl.hidden = !reason;

const again = document.getElementById('again');
again.addEventListener('click', () => {
  // Let the address change first, then show that something is happening.
  setTimeout(() => {
    again.textContent = 'Starting…';
    again.setAttribute('aria-disabled', 'true');
  }, 0);
});
