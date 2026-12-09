import './theme.css';
import './forms.css';
import './author-preview.css';
import { mount } from 'svelte';
import { get } from 'svelte/store';
import App from './App.svelte';
import { applyTheme, effectiveMode, themePref } from './theme/apply';

// The brand theme before the first paint (no one is signed in yet); App.svelte follows the role and the mode after.
applyTheme(null, effectiveMode(get(themePref), window.matchMedia('(prefers-color-scheme: dark)').matches));

const target = document.getElementById('app');
if (!target) throw new Error('missing #app');

export default mount(App, { target });
