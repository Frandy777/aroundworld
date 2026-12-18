// The loading screen is static markup in index.html so it paints before any script arrives; this only drives its bar and removes it.
const root = document.getElementById('boot');

export function setLoading(fraction: number) {
  if (!root) return;
  const percent = Math.round(fraction * 100);
  root.classList.remove('seek');
  root.style.setProperty('--percent', String(percent));
  root.querySelector('b')!.textContent = `${percent}%`;
}

export const endLoading = () => root?.remove();
