/** One versioned source for the player and the HTML's high-priority preload. */
export const heroFilmPhoneMedia = '(max-width: 639px)';

export const heroFilmAssets = {
  movie: '/film/sharetexts-landing-v12-light.mp4',
  poster: '/film/sharetexts-landing-v12-light-poster.webp',
  mobile: {
    movie: '/film/sharetexts-landing-v12-light-mobile.mp4',
    poster: '/film/sharetexts-landing-v12-light-mobile-poster.webp',
  },
} as const;

export const heroFilmDarkAssets = {
  movie: '/film/sharetexts-landing-v12-dark.mp4',
  poster: '/film/sharetexts-landing-v12-dark-poster.webp',
  mobile: {
    movie: '/film/sharetexts-landing-v12-dark-mobile.mp4',
    poster: '/film/sharetexts-landing-v12-dark-mobile-poster.webp',
  },
} as const;
