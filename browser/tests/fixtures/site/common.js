// Fixture helpers. Counts submissions so tests can prove nothing auto-submits.
window.fixture = { submits: 0 };
document.addEventListener(
  'submit',
  (event) => {
    event.preventDefault();
    window.fixture.submits++;
    document.body.dataset.submits = String(window.fixture.submits);
    const next = event.target.dataset.next;
    if (next) location.assign(next);
  },
  true,
);
