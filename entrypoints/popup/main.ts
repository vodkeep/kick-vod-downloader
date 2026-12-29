import { createApp } from 'vue';
import { browser } from 'wxt/browser';
import App from './App.vue';
import { t } from '@/utils/i18n';
import { initTheme } from '@/utils/theme';
import '@/assets/style.css';

document.documentElement.lang = browser.i18n.getUILanguage();
document.title = t('extName');
void initTheme();
createApp(App).mount('#app');
