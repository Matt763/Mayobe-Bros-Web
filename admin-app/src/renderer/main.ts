import './theme.css';
import './forms.css';
import './author-preview.css';
import { mount } from 'svelte';
import App from './App.svelte';

// Follow the computer's light or dark setting (the site's rule: :root.dark holds the dark values).
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => document.documentElement.classList.toggle('dark', dark.matches);
applyTheme();
dark.addEventListener('change', applyTheme);

const target = document.getElementById('app');
if (!target) throw new Error('missing #app');

export default mount(App, { target });
