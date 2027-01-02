// Replace these values with your profile and real stats.
const CREATOR = {
  handle: '@onlyyrred',
  bio: "Videos, stories, and whatever I'm into. Glad you're here.",
  email: 'krysderee@gmail.com',
  channels: [
    {
      name: 'YouTube',
      handle: '@onlyyrred',
      url: 'https://youtube.com/@onlyyrred',
      icon: 'https://cdn.simpleicons.org/youtube/FF0033',
      brand: '#ff0033',
      metrics: [
        { value: '643', label: 'Subscribers' },
        { value: '1.5K', label: 'Total views' },
        { value: '14', label: 'Videos' },
      ],
    },
    {
      name: 'TikTok',
      handle: '@.yrred',
      url: 'https://www.tiktok.com/@.yrred',
      icon: 'https://cdn.simpleicons.org/tiktok/FFFFFF',
      brand: '#25f4ee',
      metrics: [
        { value: '6.4K', label: 'Followers' },
        { value: '66.3K', label: 'Likes' },
        { value: '6', label: 'Videos' },
      ],
    },
    {
      name: 'Instagram',
      handle: '@onlyyrred',
      url: 'https://instagram.com/onlyyrred',
      icon: 'https://cdn.simpleicons.org/instagram/E4405F',
      brand: '#e4405f',
      metrics: [
        { value: '2.9K', label: 'Followers' },
        { value: '3', label: 'Posts' },
        { value: '304', label: 'Avg. likes' },
      ],
    },
    {
      name: 'Discord',
      handle: 'Community server',
      url: 'https://discord.gg/WA2g5g96k5',
      icon: 'https://cdn.simpleicons.org/discord/5865F2',
      brand: '#5865f2',
      action: 'Join',
      metrics: [
        { value: '—', label: 'Members' },
        { value: '—', label: 'Online now' },
        { value: '—', label: 'Boosts' },
      ],
    },
  ],
};

// Odometer digits: screen readers get the plain value, the eye gets rolling columns.
function rollMarkup(value) {
  const columns = [...String(value)].map((character, index) => (/\d/.test(character)
    ? `<span class="roll-col"><i style="--d:${character};--n:${index}">${'0123456789'.replace(/./g, '<b>$&</b>')}</i></span>`
    : `<span class="roll-mark">${character}</span>`)).join('');
  const length = Math.max(2, String(value).replace(/\./g, '').length + (String(value).includes('.') ? 0.4 : 0));
  return `<span class="sr-only">${value}</span><span class="roll" aria-hidden="true" style="--len:${length}">${columns}</span>`;
}

function setRollingNumber(element, value) {
  if (element.dataset.value === value) return;
  const isUpdate = 'value' in element.dataset;
  element.dataset.value = value;
  element.innerHTML = rollMarkup(value);
  const digits = element.querySelectorAll('.roll-col i');
  if (isUpdate) digits.forEach((digit) => {
    const target = digit.style.getPropertyValue('--d');
    digit.style.setProperty('--d', 0);
    digit.getBoundingClientRect();
    digit.style.setProperty('--d', target);
  });
}

document.querySelector('#creator-handle').textContent = CREATOR.handle;
document.querySelector('#creator-bio').textContent = CREATOR.bio;
document.querySelectorAll('#contact-link, #contact-tile').forEach((link) => { link.href = `mailto:${CREATOR.email}`; });
document.querySelector('#channel-list').insertAdjacentHTML('afterbegin', CREATOR.channels.map((channel) => `
  <article class="tile tile-${channel.name.toLowerCase()} glare glass" data-channel="${channel.name.toLowerCase()}" data-pointer style="--brand:${channel.brand}">
    <div class="tile-head">
      <span class="platform-logo"><img src="${channel.icon}" alt="" loading="lazy"></span>
      <span><span class="platform-name">${channel.name}</span><span class="platform-handle">${channel.handle}</span></span>
      <a class="channel-cta" href="${channel.url}" target="_blank" rel="noopener noreferrer" aria-label="${channel.action === 'Join' ? 'Join' : 'Open'} ${channel.name}">${channel.action || 'Open'} <span aria-hidden="true">↗</span></a>
    </div>
    <div class="channel-metrics">${channel.metrics.map((metric) => `<div class="metric"><span class="metric-value">${rollMarkup(metric.value)}</span><span class="metric-label">${metric.label}</span></div>`).join('')}</div>
  </article>
`).join(''));

const compactNumber = (value) => new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
}).format(Number(value));

async function refreshDiscordStats() {
  const discordRow = document.querySelector('[data-channel="discord"]');
  const metricValues = discordRow.querySelectorAll('.metric-value');

  try {
    const inviteUrl = new URL(discordRow.querySelector('.channel-cta').href);
    const inviteCode = inviteUrl.pathname.split('/').filter(Boolean).pop();
    if (!inviteCode) throw new Error('Discord invite code is missing.');

    const response = await fetch(
      `https://discord.com/api/v10/invites/${encodeURIComponent(inviteCode)}?with_counts=true`,
      { cache: 'no-store' },
    );
    if (!response.ok) throw new Error(`Discord stats request failed (${response.status}).`);

    const data = await response.json();
    const profile = data.profile;
    const guild = data.guild;
    if (
      !profile
      || !guild
      || !Number.isFinite(profile.member_count)
      || !Number.isFinite(profile.online_count)
      || !Number.isFinite(guild.premium_subscription_count)
    ) {
      throw new Error('Discord did not return the expected server counts.');
    }

    [
      profile.member_count,
      profile.online_count,
      guild.premium_subscription_count,
    ].forEach((value, index) => {
      setRollingNumber(metricValues[index], compactNumber(value));
    });
  } catch (error) {
    console.error('Unable to refresh Discord stats.', error);
    metricValues.forEach((value) => {
      if (!value.dataset.value) setRollingNumber(value, 'N/A');
    });
  }
}

refreshDiscordStats();
window.setInterval(refreshDiscordStats, 60 * 1000);

// Live Indonesian time (WIB, UTC+7 all year) and working hours. Change OPEN and CLOSE to move the hours.
// DAYS_OFF counts from Sunday = 0 to Saturday = 6. The "Mon to Fri" text is in setupHours.
const WORK = { OPEN: 10, CLOSE: 22, DAYS_OFF: [0, 6] };

function updateClock() {
  const now = new Date(Date.now() + 7 * 3600 * 1000); // read with the UTC getters, this is WIB
  const two = (value) => String(value).padStart(2, '0');
  const [hours, minutes, seconds] = [now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds()];
  const day = hours * 60 + minutes;
  const isOff = (ahead) => WORK.DAYS_OFF.includes((now.getUTCDay() + ahead) % 7);
  const open = !isOff(0) && hours >= WORK.OPEN && hours < WORK.CLOSE;
  // Closed: count to the next opening, past any days off.
  let ahead = 0;
  if (!open) {
    if (hours >= WORK.OPEN) ahead = 1;
    while (ahead < 7 && isOff(ahead)) ahead += 1;
  }
  const left = ahead * 1440 + (open ? WORK.CLOSE : WORK.OPEN) * 60 - day;
  const parts = [[Math.floor(left / 1440), 'd'], [Math.floor(left / 60) % 24, 'h'], [left % 60, 'm']];
  const wait = parts.filter(([value]) => value).slice(0, 2).map(([value, unit]) => value + unit).join(' ');
  const write = (selector, text) => {
    const element = document.querySelector(selector);
    if (element && element.textContent !== text) element.textContent = text;
  };
  const tile = document.querySelector('#signal-period');
  tile.classList.add('is-live');
  write('#signal-period', `${two(hours)}:${two(minutes)} WIB`);
  write('#hours-time', `${two(hours)}:${two(minutes)}`);
  write('#hours-seconds', `:${two(seconds)}`);
  write('#hours-state', open ? 'Open now' : isOff(0) ? 'Day off' : 'Closed now');
  write('#hours-wait', open ? `Closes in ${wait}` : `Opens in ${wait}`);
  const panel = document.querySelector('#hours');
  panel.classList.toggle('is-open', open);
  panel.classList.toggle('is-off', isOff(0));
  panel.style.setProperty('--now', ((day + seconds / 60) / 1440).toFixed(5));
  panel.hidden = false;
}

function setupHours() {
  const panel = document.querySelector('#hours');
  panel.style.setProperty('--open', WORK.OPEN / 24);
  panel.style.setProperty('--close', WORK.CLOSE / 24);
  const label = (hour) => `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
  document.querySelector('#hours-range').textContent = `Mon to Fri, ${`${label(WORK.OPEN)} to ${label(WORK.CLOSE)} WIB`.replaceAll(' ', '\u00a0')}`;
  // Visitors outside WIB also see the hours on their own clock.
  if (new Date().getTimezoneOffset() !== -420) {
    const local = (hour) => new Date(Date.UTC(2000, 0, 1, hour - 7) - new Date().getTimezoneOffset() * 60000)
      .toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).replace(':00', '');
    document.querySelector('#hours-local').textContent = `${local(WORK.OPEN)} to ${local(WORK.CLOSE)} your time`;
  }
  updateClock();
  window.setInterval(updateClock, 1000);
}
setupHours();

// YouTube keeps a 1280px thumbnail for most videos. Without one it sends a 120px placeholder.
function showSharpest(image, url) {
  const large = url.replace(/\/(?:hq|mq|sd)?default\.jpg/, '/maxresdefault.jpg');
  if (image.dataset.source === url) return;
  image.dataset.source = url;
  const probe = new Image();
  probe.onload = () => { image.src = probe.naturalWidth > 480 ? large : url; };
  probe.onerror = () => { image.src = url; };
  probe.src = large;
}

function showLatestCard(platform, content) {
  if (!content) return;
  const card = document.querySelector(`#latest-${platform}-card`);
  const image = document.querySelector(`#latest-${platform}-image`);
  const title = document.querySelector(`#latest-${platform}-title`);
  const date = document.querySelector(`#latest-${platform}-date`);
  card.href = content.url;
  title.textContent = content.title;
  date.dateTime = content.publishedAt || content.createdAt || '';
  date.textContent = date.dateTime
    ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(date.dateTime))
    : '';
  if (content.thumbnailUrl) showSharpest(image, content.thumbnailUrl);
  card.hidden = false;
  document.querySelector('#latest-section').hidden = false;
}

async function refreshYoutubeStats() {
  try {
    const response = await fetch('./youtube-stats.json', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'YouTube stats are unavailable.');

    const youtubeRow = document.querySelector('[data-channel="youtube"]');
    const metricValues = youtubeRow.querySelectorAll('.metric-value');
    setRollingNumber(metricValues[0], compactNumber(data.subscribers));
    setRollingNumber(metricValues[1], compactNumber(data.views));
    setRollingNumber(metricValues[2], compactNumber(data.videos));
    document.querySelector('#stats-state').textContent = 'YouTube updated';
    showLatestCard('upload', data.latestUpload);

  } catch {
    document.querySelector('#stats-state').textContent = 'YouTube offline';
  }
}

refreshYoutubeStats();
window.setInterval(refreshYoutubeStats, 5 * 60 * 1000);

// A GFX opens large on the page. Without this, the link simply opens the image.
function setupGfx() {
  const cards = [...document.querySelectorAll('.gfx-card')];
  if (!cards.length || !window.HTMLDialogElement) return;
  const viewer = document.createElement('dialog');
  viewer.className = 'theater';
  viewer.innerHTML = '<img alt=""><button class="theater-close" type="button" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>';
  document.body.append(viewer);
  let current = 0;
  const show = (index) => {
    current = (index + cards.length) % cards.length;
    const card = cards[current];
    const image = Object.assign(new Image(), { src: card.href, alt: card.querySelector('img').alt });
    viewer.querySelector('img').replaceWith(image);
    viewer.setAttribute('aria-label', card.dataset.title);
    return image;
  };
  cards.forEach((card, index) => card.addEventListener('click', (event) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    const image = show(index);
    // Grow out of the card that was clicked.
    const box = card.querySelector('.gfx-frame').getBoundingClientRect();
    image.style.setProperty('--from-x', `${box.x + box.width / 2 - innerWidth / 2}px`);
    image.style.setProperty('--from-y', `${box.y + box.height / 2 - innerHeight / 2}px`);
    image.style.setProperty('--from-scale', box.width / Math.min(innerWidth * 0.92, innerHeight * 0.88));
    viewer.showModal();
  }));
  viewer.addEventListener('click', (event) => { if (event.target === viewer || event.target.closest('button')) viewer.close(); });
  viewer.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') show(current + 1);
    if (event.key === 'ArrowLeft') show(current - 1);
  });
}
setupGfx();
