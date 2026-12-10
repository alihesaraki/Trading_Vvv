// JavaScript dependencies are resolved from the entry; CSS order controls the cascade.
export const bundles = {
    app: { entry: 'src/application.js', out: 'dist/app.js' },
    styles: {
        dir: 'src/', out: 'dist/style.css',
        files: [
            // Base: tokens, breakpoints, resets, typography
            'styles/base/tokens.css',
            'styles/base/breakpoints.css',
            'styles/base/reset.css',
            
            // Layout: page structure, shells, containers
            'styles/layout/topbar.css',
            'styles/layout/chart.css',
            'styles/layout/watchlist.css',
            'styles/layout/responsive.css',
            'styles/layout/mobile.css',
            
            // Components: reusable UI elements
            'styles/components/menus.css',
            'styles/components/forms.css',
            'styles/components/color-picker.css',
            'styles/components/number-input.css',
            'styles/components/confirm.css',
            'styles/components/settings-tabs.css',
            
            // Features: feature-specific styles
            'styles/features/chart-settings.css',
            'styles/features/drawings.css',
            'styles/features/replay.css',
            'styles/features/alerts.css',
            'styles/features/multichart.css',
            'styles/features/indicators.css',

            // Design system: unified laptop sizing, loaded last so shared tokens win
            'styles/components/design-system.css',
        ],
    },
};
