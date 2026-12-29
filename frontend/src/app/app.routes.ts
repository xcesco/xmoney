import { Routes } from '@angular/router';

import { authGuard } from './core/auth.guard';

/**
 * Top-level routes. Every page is lazy-loaded (`loadComponent`) so the
 * initial bundle only contains the shell; pages are fetched on demand.
 *
 * The feature sections (accounts, transactions, …) are placeholder pages
 * until their tasks (006–012) implement them; `withComponentInputBinding`
 * feeds each route's static `data.section` to the component's `section`
 * input.
 *
 * Task 013: every route but `/login` carries [`authGuard`] — with the
 * password gate enabled it redirects to the login page; with the gate
 * disabled (no `XMONEY_AUTH_PASSWORD`) it lets everything through, so
 * the stack behaves exactly like before.
 */
export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  {
    path: 'login',
    title: 'XMoney — Accedi / Sign in',
    loadComponent: () => import('./pages/login/login.component').then((m) => m.LoginComponent),
  },
  {
    path: 'dashboard',
    title: 'XMoney — Dashboard',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/overview/overview.component').then((m) => m.OverviewComponent),
  },
  {
    path: 'accounts',
    title: 'XMoney — Conti / Accounts',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/accounts/accounts.component').then((m) => m.AccountsComponent),
  },
  {
    path: 'transactions',
    title: 'XMoney — Movimenti / Transactions',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/transactions/transactions.component').then((m) => m.TransactionsComponent),
  },
  {
    path: 'investments',
    title: 'XMoney — Investimenti / Investments',
    data: { section: 'investments' },
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/investments/investments.component').then((m) => m.InvestmentsComponent),
  },
  {
    path: 'portfolio',
    title: 'XMoney — Portafoglio / Portfolio',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/portfolio/portfolio.component').then((m) => m.PortfolioComponent),
  },
  {
    path: 'schedule',
    canActivate: [authGuard],
    title: 'XMoney — Scadenzario / Schedule',
    data: { section: 'schedule' },
    loadComponent: () =>
      import('./pages/schedule/schedule.component').then((m) => m.ScheduleComponent),
  },
  {
    path: 'budget',
    canActivate: [authGuard],
    title: 'XMoney — Budget',
    data: { section: 'budget' },
    loadComponent: () => import('./pages/budget/budget.component').then((m) => m.BudgetComponent),
  },
  {
    path: 'reports',
    canActivate: [authGuard],
    title: 'XMoney — Report',
    loadComponent: () =>
      import('./pages/reports/reports.component').then((m) => m.ReportsComponent),
  },
  {
    path: 'categories',
    canActivate: [authGuard],
    title: 'XMoney — Categorie e controparti / Categories & payees',
    loadComponent: () =>
      import('./pages/categories/categories.component').then((m) => m.CategoriesComponent),
  },
  {
    path: 'import',
    canActivate: [authGuard],
    title: 'XMoney — Importa dati / Import data',
    loadComponent: () => import('./pages/import/import.component').then((m) => m.ImportComponent),
  },
  {
    path: 'explorer',
    canActivate: [authGuard],
    title: 'XMoney — Database explorer',
    loadComponent: () =>
      import('./pages/explorer/explorer.component').then((m) => m.ExplorerComponent),
  },
  {
    path: 'settings',
    canActivate: [authGuard],
    title: 'XMoney — Settings',
    loadComponent: () =>
      import('./pages/settings/settings.component').then((m) => m.SettingsComponent),
  },
  {
    path: 'ui-gallery',
    canActivate: [authGuard],
    title: 'XMoney — UI Gallery',
    loadComponent: () => import('./pages/gallery/gallery.component').then((m) => m.GalleryComponent),
  },
  { path: '**', redirectTo: 'dashboard' },
];