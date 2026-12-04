import { liveStreak, recordVote, openStreakModal } from "./streak.js";
import { setLinkedText } from "./linkify.js";
import { getBackend, isBackendConfigured } from "./backend.js";
import { startRoomFlow } from "./rooms.js?v=4";
import { matchesPulse } from "./pulse-filters.mjs";
import { shareIcon } from "./share-icons.js";
import { matchesPollSearch } from "./poll-search.mjs";

(() => {
  const storageKey = "trggr-polls-v1";
  const voteKey = "trggr-votes-v1";
  const grid = document.querySelector("#poll-grid");
  if (!grid) return;

  const status = document.querySelector("#backend-status");
  const getStored = (key, fallback) => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      console.warn(`Could not read ${key} from local storage.`, error);
      return fallback;
    }
  };
  const save = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn(`Could not save ${key} to local storage.`, error);
    }
  };

  let polls = [];
  let voted = {};
let roomsByPoll = new Map();
let hostablePolls = new Set();
  let userId = null;
  let pins = new Set();
  let pinError = null;
  let followingIds = new Set();
  let takes = new Map();
  let loading = false;
  let category = new URLSearchParams(window.location.search).get("category") || "All";
  let sharedPollId = new URLSearchParams(window.location.search).get("poll");
  const requestedPulse = new URLSearchParams(window.location.search).get("pulse");
  let query = "";
  let sortMode = "newest";
  let pulseFilter = ["closing", "voted", "unvoted", "pinned"].includes(requestedPulse) ? requestedPulse : "all";
  let backend;
  const selectedFilter = document.querySelector(`[data-category="${CSS.escape(category)}"]`);
  if (selectedFilter) {
    document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip === selectedFilter));
  }

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function setStatus(message, mode = "info") {
    status.hidden = false;
    status.dataset.mode = mode;
    status.querySelector(".backend-message").textContent = message;
    status.querySelector("a").hidden = Boolean(backend && userId);
  }

  function setCategories(categories) {
    const allButton = document.querySelector('[data-category="All"]');
    const buttons = categories.map((name) => {
      const button = el("button", `filter-chip${name.toLowerCase() === category.toLowerCase() ? " active" : ""}`, name);
      button.type = "button";
      button.dataset.category = name;
      return button;
    });
    allButton.classList.toggle("active", category === "All");
    document.querySelector("#filters").replaceChildren(allButton, ...buttons);
    ensureFollowingChip();
  }

  function ensureFollowingChip() {
    const filters = document.querySelector("#filters");
    const existing = filters.querySelector("[data-category=Following]");
    if (!userId) {
      existing?.remove();
      filters.querySelector("[data-category=\"For You\"]")?.remove();
      return;
    }
    if (!filters.querySelector("[data-category=\"For You\"]")) {
      const forYou = el("button", `filter-chip${category === "For You" ? " active" : ""}`, "For You");
      forYou.type = "button";
      forYou.dataset.category = "For You";
      filters.querySelector("[data-category=All]")?.before(forYou);
    }
    if (existing) return;
    const chip = el("button", `filter-chip${category === "Following" ? " active" : ""}`, "Following");
    chip.type = "button";
    chip.dataset.category = "Following";
    filters.querySelector("[data-category=All]")?.after(chip);
  }

  function displayDemoPolls() {
    setCategories(window.TRGGR_CATEGORIES);
    let stored = getStored(storageKey, null);
    if (!Array.isArray(stored)) {
      stored = JSON.parse(JSON.stringify(window.TRGGR_SEED_POLLS));
      save(storageKey, stored);
    } else {
      const existingIds = new Set(stored.filter((poll) => poll && typeof poll.id === "string").map((poll) => poll.id));
      const newPolls = window.TRGGR_SEED_POLLS.filter((poll) => !existingIds.has(poll.id));
      if (newPolls.length) {
        stored.push(...JSON.parse(JSON.stringify(newPolls)));
        save(storageKey, stored);
      }
    }
    polls = stored;
    voted = getStored(voteKey, {});
    setStatus("LOCAL MODE — polls and votes stay in this browser. Sign in to use the shared TRGGA feed.", "demo");
  }

  function verdictFor(poll, position, total) {
    if (total < 5) return "YOUR VOTE IS IN ✓";
    const mine = poll.votes[position] || 0;
    const share = Math.round((mine / total) * 100);
    const top = Math.max(...poll.votes);
    if (mine === top && poll.votes.filter((count) => count === top).length === 1) return `WITH THE ROOM · ${share}% ✓`;
    if (share <= 25) return `BOLD PICK · ONLY ${share}% ✓`;
    return `SPLIT ROOM · ${share}% WITH YOU ✓`;
  }

  function paintStreak(celebrate) {
    const actions = document.querySelector(".header-actions");
    const count = liveStreak();
    let chip = document.querySelector(".streak-chip");
    if (!actions || !count) { chip?.remove(); return; }
    if (!chip) {
      chip = el("button", "streak-chip");
      chip.type = "button";
      chip.addEventListener("click", openStreakModal);
      actions.prepend(chip);
    }
    chip.textContent = `🗳️ ${count}`;
    chip.setAttribute("aria-label", `${count}-day voting streak. Tap for stats.`);
    if (celebrate) {
      chip.classList.remove("pop");
      void chip.offsetWidth;
      chip.classList.add("pop");
    }
  }

  function bumpStreak() {
    if (recordVote()) paintStreak(true);
  }
  function mapPoll(row) {
    const options = Array.isArray(row.options) ? row.options : [];
    return {
      id: row.id,
      category: row.category,
      createdMs: new Date(row.created_at).getTime(),
      question: row.question,
      tag: row.tag,
      creator: row.creator,
      time: new Date(row.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
      optionIds: options.map((option) => option.id),
      choices: options.map((option) => option.label),
      images: options.map((option) => option.image_path
        ? backend.storage.from("poll-option-images").getPublicUrl(option.image_path).data.publicUrl
        : null),
      votes: options.map((option) => Number(option.votes)),
      votedPosition: row.my_option_position === null ? null : Number(row.my_option_position),
      closesAt: row.closes_at ? new Date(row.closes_at).getTime() : null,
      official: Boolean(row.official)
    };
  }

  const PAGE_SIZE = 6;
  let shownCount = PAGE_SIZE;
  let featuredTimer = null;

  function isFeatured(poll) {
    return poll.official && !(poll.closesAt && poll.closesAt <= Date.now());
  }

  function updateStats() {
    const stats = document.querySelector("#live-stats");
    if (!stats) return;
    const votes = polls.reduce((sum, poll) => sum + poll.votes.reduce((a, b) => a + b, 0), 0);
    stats.textContent = polls.length ? `${polls.length} polls live · ${votes.toLocaleString()} votes cast` : "";
  }

  function featuredStep(track) {
    const [first, second] = track.children;
    if (first && second) return second.offsetLeft - first.offsetLeft;
    return first ? first.offsetWidth : track.clientWidth;
  }

  function featuredPages(track) {
    const step = featuredStep(track);
    const perView = step ? Math.max(1, Math.round(track.clientWidth / step)) : 1;
    return Math.max(1, track.children.length - perView + 1);
  }

  function syncFeaturedDots() {
    const track = document.querySelector("#featured-track");
    const dots = document.querySelectorAll("#featured-dots .featured-dot");
    const step = featuredStep(track);
    const active = step ? Math.min(dots.length - 1, Math.round(track.scrollLeft / step)) : 0;
    dots.forEach((dot, index) => dot.classList.toggle("active", index === active));
  }

  function renderFeatured(featured) {
    const box = document.querySelector("#featured");
    const track = document.querySelector("#featured-track");
    const dots = document.querySelector("#featured-dots");
    box.hidden = !featured.length;
    const position = track.scrollLeft;
    track.replaceChildren(...featured.map((poll) => {
      const slide = el("div", "featured-slide");
      slide.append(renderPoll(poll));
      return slide;
    }));
    track.scrollLeft = position;
    dots.replaceChildren(...Array.from({ length: featuredPages(track) }, (_, index) => {
      const dot = el("button", "featured-dot");
      dot.type = "button";
      dot.setAttribute("aria-label", `Show official poll ${index + 1}`);
      dot.addEventListener("click", () => track.scrollTo({ left: index * featuredStep(track), behavior: "smooth" }));
      return dot;
    }));
    dots.hidden = dots.children.length < 2;
    syncFeaturedDots();
    if (!track.dataset.ready) {
      track.dataset.ready = "1";
      track.addEventListener("scroll", syncFeaturedDots, { passive: true });
      ["pointerenter", "focusin", "touchstart"].forEach((name) => box.addEventListener(name, () => { box.dataset.paused = "1"; }, { passive: true }));
      ["pointerleave", "focusout", "touchend"].forEach((name) => box.addEventListener(name, () => { delete box.dataset.paused; }, { passive: true }));
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        featuredTimer = window.setInterval(() => {
          const count = featuredPages(track);
          if (count < 2 || box.dataset.paused || document.hidden) return;
          const step = featuredStep(track);
          const next = (Math.round(track.scrollLeft / step) + 1) % count;
          track.scrollTo({ left: next * step, behavior: "smooth" });
        }, 6000);
      }
    }
  }
  async function refreshPolls() {
    if (!backend || loading) return;
    loading = true;
    try {
      const [pollsResult, linksResult, pinsResult, followingResult] = await Promise.all([
        backend.rpc("get_public_polls"),
        backend.rpc("get_poll_creator_links"),
        userId ? backend.rpc("get_my_pins") : Promise.resolve({ data: [] }),
        userId ? backend.rpc("get_my_connections", { p_kind: "following" }) : Promise.resolve({ data: [] })
      ]);
      roomsByPoll = new Map();
      hostablePolls = new Set();
      if (userId) {
        const [roomsResult, hostResult] = await Promise.all([backend.rpc("get_rooms"), backend.rpc("get_my_hostable_polls")]);
        (hostResult.data || []).forEach((row) => hostablePolls.add(row.poll_id));
        (roomsResult.data || []).forEach((room) => { if (!roomsByPoll.has(room.poll_id)) roomsByPoll.set(room.poll_id, room); });
      }
      followingIds = new Set((followingResult.data || []).map((row) => row.id));
      ensureFollowingChip();
      if (pollsResult.error) throw pollsResult.error;
      const creatorByPoll = new Map((linksResult.data || []).map((link) => [link.poll_id, link.creator_id]));
      pinError = pinsResult.error || null;
      if (pinError) console.error("Could not load pinned polls.", pinError);
      pins = new Set((pinsResult.data || []).map((row) => row.poll_id));
      polls = (pollsResult.data || []).map(mapPoll);
      polls.forEach((poll) => { poll.creatorId = creatorByPoll.get(poll.id) || null; });
      voted = {};
      polls.forEach((poll) => {
        if (poll.votedPosition !== null) voted[poll.id] = poll.votedPosition;
      });
      updateStats();
      const isTyping = () => [...document.querySelectorAll("#poll-grid .take-input, #featured-track .take-input")].some((input) => input.value.trim() || input === document.activeElement);
      paintStreak(false);
      const firstPaint = !document.documentElement.classList.contains("polls-settled");
      if (firstPaint && userId && localStorage.getItem("trgga-pref-foryou") !== "off" && !sharedPollId && pulseFilter === "all" && !new URLSearchParams(window.location.search).get("category") && Object.keys(voted).length) {
        category = "For You";
        document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip.dataset.category === "For You"));
      }
      if (firstPaint && !isTyping()) renderIfChanged();
      await loadTakes(polls.filter((poll) => isTakesVisible(poll)).map((poll) => poll.id));
      document.documentElement.classList.add("polls-settled");
      if (!isTyping()) renderIfChanged();      if (sharedPollId) {
        const targetPoll = polls.find((poll) => poll.id === sharedPollId);
        if (targetPoll) {
          category = targetPoll.category;
          document.querySelectorAll(".filter-chip").forEach((chip) => {
            chip.classList.toggle("active", chip.dataset.category.toLowerCase() === category.toLowerCase());
          });
          render();
          document.getElementById(`poll-${targetPoll.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
          sharedPollId = null;
        }
      }
      if (pinError) setStatus("Pinned polls couldn't load. Try refreshing the page.", "error");
      else status.hidden = true;
    } catch (error) {
      console.error("Could not load the shared poll feed.", error);
      setStatus(`The shared feed could not load: ${error.message}. Refresh to try again.`, "error");
    } finally {
      loading = false;
    }
  }

  function isTakesVisible(poll) {
    const closed = Boolean(poll.closesAt) && poll.closesAt <= Date.now();
    return closed || (poll.votedPosition !== undefined && poll.votedPosition !== null);
  }

  async function loadTakes(ids) {
    if (!backend || !ids.length) return;
    const { data, error } = await backend.rpc("get_takes", { p_poll_ids: ids.slice(0, 60) });
    if (error) {
      console.error("Could not load takes.", error);
      return;
    }
    ids.forEach((id) => takes.delete(id));
    (data || []).forEach((row) => {
      if (!takes.has(row.poll_id)) takes.set(row.poll_id, []);
      takes.get(row.poll_id).push(row);
    });
  }

  function renderTakes(poll) {
    const wrap = el("div", "takes");
    wrap.dataset.poll = poll.id;
    const rows = takes.get(poll.id) || [];
    const closed = Boolean(poll.closesAt) && poll.closesAt <= Date.now();
    const hasVoted = poll.votedPosition !== undefined && poll.votedPosition !== null;
    if (rows.length) {
      wrap.append(el("span", "takes-label", "TOP TAKES · MOST AGREED FIRST"));
      rows.forEach((row) => {
        const item = el("div", `take${row.mine ? " mine" : ""}`);
        const body = setLinkedText(el("p", "take-body"), `“${row.body}”`);
        const meta = el("div", "take-meta");
        if (row.author_id && !row.mine) {
          const link = el("a", "take-author", row.author_name);
          link.href = `member.html?id=${encodeURIComponent(row.author_id)}`;
          meta.append(link);
        } else {
          meta.append(el("span", "take-author", row.mine ? "YOU" : row.author_name));
        }
        if (row.mine) {
          const remove = el("button", "take-delete", "DELETE");
          remove.type = "button";
          remove.dataset.poll = poll.id;
          meta.append(remove);
        } else if (userId) {
          const agree = el("button", `take-agree${row.i_agreed ? " agreed" : ""}`, `AGREE · ${row.agrees}`);
          agree.type = "button";
          agree.dataset.take = row.take_id;
          agree.dataset.poll = poll.id;
          agree.setAttribute("aria-pressed", String(row.i_agreed));
          meta.append(agree);
        } else {
          meta.append(el("span", "take-count", `${row.agrees} AGREE`));
        }
        if (row.mine) meta.append(el("span", "take-count", `${row.agrees} AGREE`));
        item.append(body, meta);
        wrap.append(item);
      });
    }
    if (hasVoted && !rows.some((row) => row.mine)) {
      const form = el("form", "take-form");
      form.dataset.poll = poll.id;
      const input = document.createElement("input");
      input.className = "take-input";
      input.maxLength = 100;
      input.placeholder = "Add your take in one line…";
      input.setAttribute("aria-label", "Your take");
      const submit = el("button", "button button-lime button-small", "Post");
      submit.type = "submit";
      form.append(input, submit, el("span", "take-message"));
      wrap.append(form);
    } else if (!rows.length && closed) {
      wrap.append(el("span", "takes-label", "NO TAKES YET"));
    }
    return wrap;
  }

  async function refreshTakesFor(pollId) {
    await loadTakes([pollId]);
    const poll = polls.find((item) => item.id === pollId);
    const current = document.querySelector(`#poll-grid .takes[data-poll="${CSS.escape(pollId)}"], #featured-track .takes[data-poll="${CSS.escape(pollId)}"]`);
    if (poll && current) current.replaceWith(renderTakes(poll));
  }

  function timeLeft(closesAt) {
    const ms = closesAt - Date.now();
    if (ms <= 0) return null;
    const minutes = Math.ceil(ms / 60000);
    if (minutes < 60) return `${minutes}M LEFT`;
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return `${hours}H LEFT`;
    return `${Math.floor(hours / 24)}D LEFT`;
  }

  function renderPoll(poll) {
    const card = el("article", "poll-card");
    card.id = `poll-${poll.id}`;
    const top = el("div", "poll-card-top");
    const closed = Boolean(poll.closesAt) && poll.closesAt <= Date.now();
    const remaining = poll.closesAt ? timeLeft(poll.closesAt) : null;
    const labelWrap = el("span", "poll-label-wrap");
    labelWrap.append(el("span", "poll-label", poll.tag || `${poll.category.toUpperCase()} CHECK`));
    if (poll.official) labelWrap.append(el("span", "official-badge", "OFFICIAL"));
    if (closed) labelWrap.append(el("span", "timer-badge closed", "CLOSED"));
    else if (remaining) labelWrap.append(el("span", "timer-badge", remaining));
    top.append(labelWrap, el("span", "category-label", poll.category.toUpperCase()));

    const title = el("h3", "poll-question", poll.question);
    const meta = el("p", "poll-meta");
    if (poll.creatorId) {
      const creatorLink = el("a", "poll-creator-link", poll.creator);
      creatorLink.href = `member.html?id=${encodeURIComponent(poll.creatorId)}`;
      meta.append(creatorLink, document.createTextNode(`  ·  ${poll.time || "JUST NOW"}`));
    } else {
      meta.textContent = `${poll.creator || "TRGGA community"}  ·  ${poll.time || "JUST NOW"}`;
    }
    const options = el("div", "poll-options");
    const total = poll.votes.reduce((sum, count) => sum + count, 0);
    const votedPosition = poll.votedPosition === undefined ? voted[poll.id] : poll.votedPosition;

    poll.choices.forEach((choice, index) => {
      const percent = total ? Math.round((poll.votes[index] / total) * 100) : 0;
      const selected = votedPosition === index;
      const hasVoted = votedPosition !== undefined && votedPosition !== null;
      const button = el("button", `poll-option${selected ? " selected" : ""}${hasVoted || closed ? " show-results" : ""}`);
      button.type = "button";
      button.dataset.poll = poll.id;
      button.dataset.option = String(index);
      button.disabled = hasVoted || closed;
      button.setAttribute("aria-pressed", String(selected));
      const optionTop = el("span", "option-top");
      optionTop.append(el("span", "option-name", choice), el("span", "option-percent", `${percent}%`));
      const content = el("span", "option-content");
      content.append(optionTop);
      const imageUrl = poll.images?.[index];
      if (imageUrl) {
        const image = el("img", "option-image");
        image.src = imageUrl;
        image.alt = `${choice} option`;
        image.loading = poll.official ? "eager" : "lazy";
        if (poll.official) image.fetchPriority = "high";
        image.decoding = "async";
        image.referrerPolicy = "no-referrer";
        content.prepend(image);
      }
      if (hasVoted || closed) {
        const meter = el("span", "option-meter");
        const meterFill = el("span", "option-meter-fill");
        meterFill.style.width = "0%";
        meter.append(meterFill);
        content.append(meter);
        if (selected) {
          const badge = el("span", "option-yours", "YOUR PICK");
          optionTop.prepend(badge);
        }
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => { meterFill.style.width = `${percent}%`; }));
      }
      button.append(content);
      options.append(button);
    });

    const footer = el("div", "poll-card-footer");
    footer.append(
      el("span", "vote-count", `${total.toLocaleString()} ${backend ? "VOTES" : "LOCAL VOTES"}`),
      el("span", "vote-hint", closed ? "VOTING CLOSED" : votedPosition !== undefined && votedPosition !== null ? verdictFor(poll, votedPosition, total) : backend && !userId ? "SIGN IN TO VOTE ↗" : "PICK A SIDE ↗")
    );
    if (backend && userId) {
      const liveRoom = roomsByPoll.get(poll.id);
      if (liveRoom) {
        const join = el("a", "poll-room live", liveRoom.status === "live" ? "LIVE ROOM · JOIN" : "ROOM SOON · VIEW");
        join.href = `room.html?id=${encodeURIComponent(liveRoom.id)}`;
        footer.append(join);
      } else if (hostablePolls.has(poll.id)) {
        const start = el("button", "poll-room", "START A ROOM");
        start.type = "button";
        start.dataset.roomStart = poll.id;
        start.dataset.roomQuestion = poll.question;
        footer.append(start);
      }
    }
    if (backend) {
      const pinned = pins.has(poll.id);
      const pin = el("button", `poll-pin${pinned ? " pinned" : ""}`, pinned ? "PINNED ✓" : "PIN");
      pin.type = "button";
      pin.dataset.pin = poll.id;
      pin.setAttribute("aria-pressed", String(pinned));
      footer.append(pin);

    }
    card.append(top, title, meta, options);
    if (votedPosition !== undefined && votedPosition !== null) {
      const share = el("div", "poll-share");
      const resultSummary = poll.choices
        .map((choice, index) => `${choice}: ${total ? Math.round((poll.votes[index] / total) * 100) : 0}%`)
        .join(" · ");
      const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);
      const url = new URL(isLocal ? `index.html?poll=${encodeURIComponent(poll.id)}#polls` : `p/${encodeURIComponent(poll.id)}`, window.location.href).href;
      const shareText = `I voted "${poll.choices[votedPosition]}" on TRGGA: ${poll.question} — ${resultSummary}`;
      const shareButton = el("button", "poll-share-native", "Share my take ↗");
      shareButton.type = "button";
      shareButton.setAttribute("aria-label", "Share this vote using your device's sharing options, including Instagram when available");
      shareButton.dataset.shareTitle = poll.question;
      shareButton.dataset.shareText = shareText;
      shareButton.dataset.shareUrl = url;
      const xLink = el("a", "poll-share-link");
      xLink.append(shareIcon("x"));
      xLink.href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(url)}`;
      xLink.target = "_blank";
      xLink.rel = "noopener noreferrer";
      xLink.setAttribute("aria-label", "Share your vote on X");
      const whatsappLink = el("a", "poll-share-link");
      whatsappLink.append(shareIcon("whatsapp"));
      whatsappLink.href = `https://wa.me/?text=${encodeURIComponent(`${shareText} ${url}`)}`;
      whatsappLink.target = "_blank";
      whatsappLink.rel = "noopener noreferrer";
      whatsappLink.setAttribute("aria-label", "Share your vote on WhatsApp");
      const instagramButton = el("button", "poll-share-link");
      instagramButton.append(shareIcon("instagram"));
      instagramButton.type = "button";
      instagramButton.dataset.shareTitle = poll.question;
      instagramButton.dataset.shareText = shareText;
      instagramButton.dataset.shareUrl = url;
      instagramButton.dataset.instagram = "true";
      instagramButton.setAttribute("aria-label", "Copy your vote and open Instagram to share it");
      const snapchatLink = el("a", "poll-share-link");
      snapchatLink.append(shareIcon("snapchat"));
      snapchatLink.href = `https://www.snapchat.com/scan?attachmentUrl=${encodeURIComponent(url)}`;
      snapchatLink.target = "_blank";
      snapchatLink.rel = "noopener noreferrer";
      snapchatLink.setAttribute("aria-label", "Share your vote on Snapchat");
      const feedback = el("span", "poll-share-feedback");
      feedback.setAttribute("role", "status");
      share.append(xLink, whatsappLink, instagramButton, snapchatLink, shareButton, feedback);
      card.append(share);
    }
    if (backend && isTakesVisible(poll)) card.append(renderTakes(poll));
    card.append(footer);
    return card;
  }

  let lastSignature = null;
  const frozenOrder = { key: null, ids: [] };

  function renderIfChanged() {
    const signature = JSON.stringify([
      polls.map((poll) => [poll.id, poll.votes, poll.votedPosition, poll.closesAt]),
      polls.filter((poll) => matchesPulse(poll, "closing", voted, pins, Date.now())).map((poll) => poll.id),
      [...pins], Boolean(pinError), [...roomsByPoll.keys()], [...hostablePolls], [...followingIds], [...takes], userId
    ]);
    if (signature === lastSignature) return;
    const y = window.scrollY;
    render();
    lastSignature = signature;
    if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
  }

  function render() {
    lastSignature = null;
    updateStats();
    const now = Date.now();
    const matching = polls.filter((poll) => {
      const matchesCategory = category === "All" || category === "For You"
        || (category === "Following" ? Boolean(poll.creatorId && followingIds.has(poll.creatorId)) : poll.category.toLowerCase() === category.toLowerCase());
      const matchesQuery = matchesPollSearch(poll, query);
      return matchesCategory && matchesQuery;
    });
    const visible = matching.filter((poll) => matchesPulse(poll, pulseFilter, voted, pins, now));
    const activeLabels = { closing: "Closing in 24 hours", voted: "Your votes", unvoted: "Ready for your vote", pinned: "Pinned polls" };
    document.querySelector("#pulse-active").hidden = pulseFilter === "all";
    document.querySelector("#pulse-active-label").textContent = activeLabels[pulseFilter] || "";
    document.querySelector("#find-unvoted").setAttribute("aria-pressed", String(pulseFilter === "unvoted"));
    if (category === "For You") {
      const affinity = new Map();
      polls.forEach((poll) => {
        if (voted[poll.id] !== undefined) affinity.set(poll.category, (affinity.get(poll.category) || 0) + 1);
      });
      const total = [...affinity.values()].reduce((sum, count) => sum + count, 0) || 1;
      const score = (poll) => {
        const taste = (affinity.get(poll.category) || 0) / total;
        const hours = Math.max(0, (now - (poll.createdMs || now)) / 3600000);
        const hot = Math.log10(2 + poll.votes.reduce((sum, count) => sum + count, 0));
        const fresh = 1 / (1 + hours / 36);
        const unseen = voted[poll.id] === undefined ? 2 : -1;
        const followed = poll.creatorId && followingIds.has(poll.creatorId) ? 0.8 : 0;
        return taste * 4 + hot + fresh * 1.5 + unseen + followed;
      };
      visible.sort((a, b) => score(b) - score(a));
    } else if (sortMode === "trending") {
      visible.sort((a, b) => b.votes.reduce((s, c) => s + c, 0) - a.votes.reduce((s, c) => s + c, 0));
    } else if (sortMode === "closing") {
      const open = visible.filter((poll) => poll.closesAt && poll.closesAt > now).sort((a, b) => a.closesAt - b.closesAt);
      visible.length = 0;
      visible.push(...open);
    }
    // Keep cards where they are while the user stays on this view, so a vote never makes its card jump away.
    const orderKey = `${category}|${sortMode}|${query}|${pulseFilter}`;
    if (frozenOrder.key === orderKey) {
      const rank = new Map(frozenOrder.ids.map((id, index) => [id, index]));
      const unknown = category === "For You" ? 1e9 : -1;
      const place = (poll) => (rank.has(poll.id) ? rank.get(poll.id) : unknown);
      visible.sort((a, b) => place(a) - place(b));
    }
    frozenOrder.key = orderKey;
    frozenOrder.ids = visible.map((poll) => poll.id);
    const showFeatured = pulseFilter === "all" && (category === "All" || category === "For You") && !query && sortMode !== "closing";
    const featured = showFeatured ? visible.filter(isFeatured).slice(0, 6) : [];
    const featuredIds = new Set(featured.map((poll) => poll.id));
    renderFeatured(featured);
    const rest = visible.filter((poll) => !featuredIds.has(poll.id));
    grid.replaceChildren(...rest.slice(0, shownCount).map(renderPoll));
    const filtered = Boolean(query) || !["All", "For You"].includes(category) || pulseFilter !== "all" || sortMode !== "newest";
    const resultCount = document.querySelector("#feed-results");
    resultCount.hidden = !filtered;
    resultCount.textContent = `${visible.length.toLocaleString()} ${visible.length === 1 ? "conversation" : "conversations"} found`;
    document.querySelector("#clear-feed-filters").hidden = !filtered;
    const seeMore = document.querySelector("#see-more");
    if (seeMore) seeMore.hidden = rest.length <= shownCount;
    const emptyNote = document.querySelector("#empty-state span");
    if (emptyNote) {
      const emptyMessages = {
        closing: "No polls closing in the next 24 hours here.",
        voted: backend && !userId ? "Sign in to find your votes here." : "You haven't voted on any polls here yet.",
        unvoted: "No open polls left to vote on here.",
        pinned: pinError ? "Pinned polls couldn't load. Try refreshing the page." : userId ? "No pinned polls here yet. Tap PIN on a poll to save it." : backend ? "Sign in and pin a poll to find it here." : "Pinned polls are available when connected to your account."
      };
      emptyNote.textContent = emptyMessages[pulseFilter] || (category === "Following" ? "Nothing from people you follow yet." : "Nothing on that frequency.");
    }
    document.querySelector("#empty-state").hidden = visible.length > 0;
    const pulseSignIn = document.querySelector("#pulse-sign-in");
    pulseSignIn.hidden = !(backend && !userId && (pulseFilter === "voted" || pulseFilter === "pinned"));
    pulseSignIn.href = `login.html?next=${encodeURIComponent(`index.html?pulse=${pulseFilter}#polls`)}`;
    document.querySelector("#poll-count").textContent = String(visible.length).padStart(2, "0");
  }

  document.querySelector("#see-more")?.addEventListener("click", () => {
    shownCount += PAGE_SIZE;
    render();
  });

  document.querySelector("#clear-feed-filters").addEventListener("click", () => {
    category = "All";
    query = "";
    sortMode = "newest";
    pulseFilter = "all";
    sharedPollId = null;
    shownCount = PAGE_SIZE;
    document.querySelector("#poll-search").value = "";
    document.querySelector("#poll-sort").value = "newest";
    document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip.dataset.category === "All"));
    const url = new URL(window.location.href);
    ["category", "pulse", "poll"].forEach((key) => url.searchParams.delete(key));
    window.history.replaceState(window.history.state, "", url);
    render();
  });

  document.querySelector("#pulse-clear").addEventListener("click", () => {
    pulseFilter = "all";
    shownCount = PAGE_SIZE;
    const url = new URL(window.location.href);
    url.searchParams.delete("pulse");
    window.history.replaceState(window.history.state, "", url);
    render();
  });

  document.querySelector("#find-unvoted").addEventListener("click", () => {
    pulseFilter = pulseFilter === "unvoted" ? "all" : "unvoted";
    sharedPollId = null;
    shownCount = PAGE_SIZE;
    const url = new URL(window.location.href);
    if (pulseFilter === "all") url.searchParams.delete("pulse");
    else url.searchParams.set("pulse", pulseFilter);
    url.searchParams.delete("poll");
    window.history.replaceState(window.history.state, "", url);
    render();
  });

  document.querySelector("#filters").addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (!button) return;
    category = button.dataset.category;
    shownCount = PAGE_SIZE;
    document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip === button));
    render();
  });

  document.querySelector("#poll-sort")?.addEventListener("change", (event) => {
    sortMode = event.target.value;
    shownCount = PAGE_SIZE;
    render();
  });

  document.querySelector("#poll-search").addEventListener("input", (event) => {
    query = event.target.value.trim().toLowerCase();
    shownCount = PAGE_SIZE;
    render();
  });

  [grid, document.querySelector("#featured-track")].forEach((root) => root.addEventListener("click", async (event) => {
    const instagramShare = event.target.closest("[data-instagram]");
    if (instagramShare) {
      const feedback = instagramShare.closest(".poll-share").querySelector(".poll-share-feedback");
      try {
        await navigator.clipboard.writeText(`${instagramShare.dataset.shareText} ${instagramShare.dataset.shareUrl}`);
        feedback.textContent = "Copied. Opening Instagram…";
      } catch (error) {
        console.warn("Could not copy the Instagram share.", error);
        feedback.textContent = "Couldn't copy. Opening Instagram…";
      }
      const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      window.setTimeout(() => {
        if (mobile) window.location.href = "instagram://story-camera";
        else window.open("https://www.instagram.com/direct/new/", "_blank", "noopener,noreferrer");
        if (feedback.textContent.startsWith("Copied")) feedback.textContent = "Paste in your Story or DM.";
        window.setTimeout(() => { feedback.textContent = ""; }, 4000);
      }, 400);
      return;
    }
    const shareButton = event.target.closest(".poll-share-native, .poll-share-link[data-share-url]");
    if (shareButton) {
      const payload = {
        title: shareButton.dataset.shareTitle,
        text: shareButton.dataset.shareText,
        url: shareButton.dataset.shareUrl
      };
      try {
        if (navigator.share) {
          await navigator.share(payload);
        } else {
          await navigator.clipboard.writeText(`${payload.text} ${payload.url}`);
          shareButton.textContent = "Copied — paste into Instagram ✓";
        }
      } catch (error) {
        if (error.name !== "AbortError") {
          console.error("Could not share the poll result.", error);
          shareButton.textContent = "Sharing unavailable";
        }
      }
      return;
    }
    const agreeButton = event.target.closest(".take-agree");
    if (agreeButton) {
      agreeButton.disabled = true;
      const { error } = await backend.rpc("toggle_take_agree", { p_take_id: agreeButton.dataset.take });
      if (error) setStatus(error.message, "error");
      await refreshTakesFor(agreeButton.dataset.poll);
      return;
    }
    const deleteTake = event.target.closest(".take-delete");
    if (deleteTake) {
      deleteTake.disabled = true;
      const { error } = await backend.rpc("delete_my_take", { p_poll_id: deleteTake.dataset.poll });
      if (error) setStatus(error.message, "error");
      await refreshTakesFor(deleteTake.dataset.poll);
      return;
    }
    const roomStart = event.target.closest("[data-room-start]");
    if (roomStart) {
      roomStart.disabled = true;
      const roomId = await startRoomFlow(backend, roomStart.dataset.roomStart, roomStart.dataset.roomQuestion);
      if (roomId) window.location.href = `room.html?id=${encodeURIComponent(roomId)}`;
      else roomStart.disabled = false;
      return;
    }
    const pinButton = event.target.closest(".poll-pin");
    if (pinButton) {
      if (!userId) {
        window.location.href = "login.html?next=index.html%23polls";
        return;
      }
      pinButton.disabled = true;
      try {
        const { data, error } = await backend.rpc("toggle_pin", { p_poll_id: pinButton.dataset.pin });
        if (error) throw error;
        if (data) pins.add(pinButton.dataset.pin);
        else pins.delete(pinButton.dataset.pin);
        render();
      } catch (error) {
        console.error("Could not update the pin.", error);
        setStatus(`Couldn't update your pin: ${error.message}`, "error");
        pinButton.disabled = false;
      }
      return;
    }
    const button = event.target.closest(".poll-option");
    if (!button || button.disabled) return;
    const poll = polls.find((item) => item.id === button.dataset.poll);
    const optionIndex = Number(button.dataset.option);
    if (!poll || !Number.isInteger(optionIndex) || !poll.choices[optionIndex]) return;

    if (!backend) {
      poll.votes[optionIndex] += 1;
      voted[poll.id] = optionIndex;
      save(storageKey, polls);
      save(voteKey, voted);
      render();
      return;
    }

    if (!userId) {
      window.location.href = "login.html?next=index.html%23polls";
      return;
    }

    button.disabled = true;
    try {
      const { data, error } = await backend.rpc("vote_on_poll", {
        p_poll_id: poll.id,
        p_option_id: poll.optionIds[optionIndex]
      });
      if (error) throw error;
      if (!data.recorded) {
        setStatus("You've already voted in this poll. One account, one vote.", "info");
      } else {
        bumpStreak();
        poll.votes[optionIndex] += 1;
        poll.votedPosition = optionIndex;
        voted[poll.id] = optionIndex;
        renderIfChanged();
      }
      refreshPolls();
    } catch (error) {
      console.error("Could not submit the vote.", error);
      setStatus(`Your vote wasn't recorded: ${error.message}. Try again.`, "error");
      button.disabled = false;
    }
  }));

  [grid, document.querySelector("#featured-track")].forEach((root) => root.addEventListener("submit", async (event) => {
    const takeForm = event.target.closest(".take-form");
    if (takeForm) {
      event.preventDefault();
      const input = takeForm.querySelector(".take-input");
      const message = takeForm.querySelector(".take-message");
      const submit = takeForm.querySelector("button[type=submit]");
      if (!input.value.trim()) return;
      submit.disabled = true;
      const { error } = await backend.rpc("post_take", { p_poll_id: takeForm.dataset.poll, p_body: input.value });
      if (error) {
        message.textContent = error.message;
        submit.disabled = false;
        return;
      }
      input.value = "";
      await refreshTakesFor(takeForm.dataset.poll);
      return;
    }
  }));

  async function initialize() {
    if (!isBackendConfigured()) {
      displayDemoPolls();
      render();
      return;
    }

    setStatus("Connecting to the shared TRGGA database…", "info");
    try {
      backend = await getBackend();
      const { data: categories, error: categoryError } = await backend.rpc("get_public_categories");
      if (categoryError) throw categoryError;
      setCategories(categories.map((row) => row.name));
      const { data, error } = await backend.auth.getSession();
      if (error) throw error;
      userId = data.session?.user.id || null;
      await refreshPolls();
      backend.auth.onAuthStateChange((_event, session) => {
        userId = session?.user.id || null;
        refreshPolls();
      });
      window.addEventListener("focus", refreshPolls);
      window.setInterval(() => {
        if (document.visibilityState === "visible") refreshPolls();
      }, 20000);
    } catch (error) {
      console.error("Could not connect to the shared TRGGA backend.", error);
      setStatus(`The shared backend could not connect: ${error.message}. Check auth-config.js and your database migration.`, "error");
    }
  }

  initialize();
})();
