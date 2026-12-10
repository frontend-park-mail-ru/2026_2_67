import { getCurrentUser } from '../../shared/auth.js';
import { catalogTemplate, productCardTemplate } from '../../templates/templates.js';
import { createProductCard, initProductCard } from '../../components/product-card/product-card.js';

/** Recommendations remain isolated until the recommendation API is available. */
export function renderRecommendationsPage(app: HTMLElement): void {
  const user = getCurrentUser();
  app.innerHTML = catalogTemplate({
    user, productsHtml: '', isCatalog: false, advancedCatalog: false,
    heading: 'Рекомендации', showWinterBanner: false, showRecommendations: false,
  });
  const page = app.querySelector<HTMLElement>('.catalog-page');
  const grid = page?.querySelector<HTMLElement>('.catalog-page__grid');
  if (!page || !grid) return;

  const content = page.querySelector('.catalog-page__content-inner');
  if (!content) return;
  const status = document.createElement('p');
  status.className = 'recommendations-page__status';
  status.setAttribute('role', 'status');
  status.textContent = 'Рекомендации появятся позже';
  content.querySelector('.catalog-page__heading')?.after(status);
  const pagination = page.querySelector<HTMLElement>('.catalog-page__load-more-wrap');
  if (pagination) pagination.hidden = true;

  // API connection point: replace the unavailable state with an authorized paginated recommendations request.
  void productCardTemplate;
  void createProductCard;
  void initProductCard;
}
