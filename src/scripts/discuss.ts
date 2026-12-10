/**
 * "Discuss on GitHub" (worker/src/discuss.ts): asks the API for the product's discussion, opened on
 * the first request, and goes there. A click with a modifier key (a new tab or window) follows the
 * link's own address, a search of the repository's discussions, and so does any failure to reach
 * the API, after saying so.
 */

export function startDiscussLinks() {
  document.querySelectorAll<HTMLElement>('[data-discuss]').forEach((box) => {
    const link = box.querySelector<HTMLAnchorElement>('[data-slot="discuss-link"]')!;
    const status = box.querySelector<HTMLElement>('[data-slot="discuss-status"]')!;
    const label = link.textContent;
    let busy = false;
    const ready = () => {
      busy = false;
      link.removeAttribute('aria-disabled');
      link.textContent = label;
    };
    // Back from GitHub, the page can come from the browser's cache still saying "Opening…".
    addEventListener('pageshow', (e) => e.persisted && ready());
    link.addEventListener('click', async (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (busy) return;
      busy = true;
      link.setAttribute('aria-disabled', 'true');
      link.textContent = 'Opening the discussion…';
      status.hidden = true;
      let message = 'We couldn’t reach the server. Check your connection and try again.';
      try {
        const res = await fetch(`${box.dataset.api}/api/discuss`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ product: box.dataset.product }),
        });
        const data = (await res.json().catch(() => ({}))) as { url?: unknown; message?: unknown };
        if (res.ok && typeof data.url === 'string' && data.url.startsWith('https://github.com/')) {
          location.assign(data.url);
          return;
        }
        message = typeof data.message === 'string' ? data.message : `Something went wrong (${res.status}).`;
      } catch {
        // The API couldn't be reached: the message above stands.
      }
      ready();
      status.dataset.tone = 'error';
      status.textContent = `${message} You can also look for it among the `;
      const search = document.createElement('a');
      search.href = link.href;
      search.textContent = 'discussions on GitHub';
      status.append(search, '.');
      status.hidden = false;
    });
  });
}
