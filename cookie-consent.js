const cookieBanner = document.querySelector('#cookie-banner');
const consentCookieName = 'yrred_cookie_consent';
const hasCookieChoice = document.cookie
  .split(';')
  .some((cookie) => cookie.trim().startsWith(`${consentCookieName}=`));

if (cookieBanner && hasCookieChoice) cookieBanner.hidden = true;

cookieBanner?.querySelectorAll('[data-cookie-choice]').forEach((button) => {
  button.addEventListener('click', () => {
    const choice = button.dataset.cookieChoice;
    if (choice !== 'accepted' && choice !== 'declined') {
      throw new Error('Invalid cookie consent choice.');
    }

    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${consentCookieName}=${choice}; Max-Age=15552000; Path=/; SameSite=Lax${secure}`;
    cookieBanner.classList.add('is-dismissed');
    window.setTimeout(() => {
      cookieBanner.hidden = true;
    }, 300);
  });
});
