/** One versioned source for the player and the HTML's high-priority preload. */
export const heroFilmPhoneMedia = '(max-width: 639px)';

export const heroFilmAssets = {
  movie: '/film/sharetexts-landing-v9-light.mp4',
  poster: '/film/sharetexts-landing-v9-light-poster.jpg',
  mobile: {
    movie: '/film/sharetexts-landing-v9-light-mobile.mp4',
    poster: '/film/sharetexts-landing-v9-light-mobile-poster.jpg',
  },
} as const;

export const heroFilmDarkAssets = {
  movie: '/film/sharetexts-landing-v9-dark.mp4',
  poster: '/film/sharetexts-landing-v9-dark-poster.jpg',
  mobile: {
    movie: '/film/sharetexts-landing-v9-dark-mobile.mp4',
    poster: '/film/sharetexts-landing-v9-dark-mobile-poster.jpg',
  },
} as const;
