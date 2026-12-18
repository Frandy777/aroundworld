// The loading screen is static markup in index.html so it paints before any script arrives; this only drives its bar and removes it.
const root = document.getElementById('boot');
let maxFraction = 0;

export function setLoading(fraction: number) {
  if (!root) return;
  maxFraction = Math.max(maxFraction, Math.min(1, Math.max(0, fraction)));
  const percent = Math.round(maxFraction * 100);
  root.classList.remove('seek');
  root.style.setProperty('--percent', String(percent));
  root.querySelector('b')!.textContent = `${percent}%`;
}

export const endLoading = () => root?.remove();
