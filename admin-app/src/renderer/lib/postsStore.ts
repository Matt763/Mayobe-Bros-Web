// The app's one post list (see lib/postsLoader.ts): read by the Dashboard, Posts, the Calendar and the Ctrl+K palette.
import { cms, safe } from './cms';
import { createPostsLoader } from './postsLoader';

export const posts = createPostsLoader(() => safe(() => cms.call('posts.list')));
/** The rows GET /v1/posts last returned, newest first. */
export const postRows = posts.rows;
export const postsState = posts.state;
