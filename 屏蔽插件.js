// ==UserScript==
// @name         哔哩哔哩 - 屏蔽指定内容 (重构版)
// @namespace    https://greasyfork.org.cn/zh-CN/users/193133-pana
// @version      5.0.3
// @description  按用户名/关键字/正则屏蔽B站视频、评论、动态；右下角悬浮按钮打开设置面板；无外部依赖，适配新版B站
// @author       pana (Reconstructed by nanatuo)
// @match        *://www.bilibili.com/*
// @match        *://search.bilibili.com/*
// @match        *://live.bilibili.com/*
// @match        *://space.bilibili.com/*
// @match        *://t.bilibili.com/*
// @match        *://h.bilibili.com/*
// @match        *://manga.bilibili.com/*
// @match        *://message.bilibili.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @run-at       document-start
// @noframes
// @license      GPL-3.0-or-later
// @note         重构版：去除外部依赖（arrive.js / Block_Obj.js / dayjs），内置实现配置存储、UI、屏蔽逻辑
// @note         适配 2024+ 新版B站 DOM 结构；保留原版核心功能（用户名/关键字/正则/白名单/动态/评论）
// ==/UserScript==

(function () {
  'use strict';

  // =========================================================================
  // 1. 配置存储层（替代 Block_Obj.GM）
  // =========================================================================
  const STORAGE_KEY = 'bilibili_blocker_config_v5';

  const DEFAULT_CONFIG = {
    functionEnable: true,
    usernameEnable: true,
    keywordEnable: true,
    whitelistEnable: false,
    commentEnable: false,
    commentKeywordEnable: false,
    convertEmojiEnable: false,
    showBlockUserBtnEnable: false,
    showBangBtnEnable: false,
    liveEnable: true,
    picEnable: false,
    dynamicVideo: true,
    dynamicContent: true,
    usernameArray: [],
    keywordArray: [],
    commentArray: [],
    whitelistArray: [],
  };

  const ConfigStore = {
    data: { ...DEFAULT_CONFIG },

    _getGM() {
      if (typeof GM_getValue === 'function') {
        return {
          get: (k, d) => GM_getValue(k, d),
          set: (k, v) => GM_setValue(k, v),
        };
      }
      // 兜底：localStorage
      return {
        get: (k, d) => {
          try {
            const v = localStorage.getItem(k);
            return v ? JSON.parse(v) : d;
          } catch { return d; }
        },
        set: (k, v) => {
          try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn(e); }
        },
      };
    },

    load() {
      const gm = this._getGM();
      const saved = gm.get(STORAGE_KEY, null);
      if (saved && typeof saved === 'object') {
        this.data = { ...DEFAULT_CONFIG, ...saved };
      }
      // 把字符串规则解析为 RegExp / string
      this.data.keywordArray = this._normalizeRules(this.data.keywordArray);
      this.data.commentArray = this._normalizeRules(this.data.commentArray);
    },

    save() {
      const gm = this._getGM();
      // 持久化时把 RegExp 转回字符串
      const exportData = {
        ...this.data,
        keywordArray: this.data.keywordArray.map(r => (r instanceof RegExp ? r.toString() : r)),
        commentArray: this.data.commentArray.map(r => (r instanceof RegExp ? r.toString() : r)),
      };
      gm.set(STORAGE_KEY, exportData);
    },

    _normalizeRules(arr) {
      if (!Array.isArray(arr)) return [];
      return arr
        .map(item => {
          if (item instanceof RegExp) return item;
          if (typeof item !== 'string') return null;
          const s = item.trim();
          if (!s) return null;
          // 形如 /pattern/flags
          const m = s.match(/^\/(.+)\/([gimsuy]*)$/);
          if (m) {
            try { return new RegExp(m[1], m[2]); } catch (e) {
              console.warn('无效正则已忽略:', s, e);
              return null;
            }
          }
          return s;
        })
        .filter(Boolean);
    },

    addRule(field, value) {
      if (!Array.isArray(this.data[field])) return false;
      const v = (value || '').trim();
      if (!v) return false;
      // 多个以半角逗号分隔
      const items = v.split(',').map(s => s.trim()).filter(Boolean);
      let changed = false;
      for (const it of items) {
        if (!this.data[field].some(r => r.toString() === it || r === it)) {
          this.data[field].push(...this._normalizeRules([it]));
          changed = true;
        }
      }
      if (changed) this.save();
      return changed;
    },

    removeRule(field, value) {
      if (!Array.isArray(this.data[field])) return false;
      const before = this.data[field].length;
      this.data[field] = this.data[field].filter(r => {
        const s = r instanceof RegExp ? r.toString() : r;
        return s !== value;
      });
      const changed = this.data[field].length !== before;
      if (changed) this.save();
      return changed;
    },

    set(key, value) {
      this.data[key] = value;
      this.save();
    },

    toggle(key) {
      this.data[key] = !this.data[key];
      this.save();
    },
  };

  // =========================================================================
  // 2. 工具函数
  // =========================================================================
  const Utils = {
    // 把表情/链接转成文字，便于按关键字匹配
    convertEmojiToText(html) {
      if (!html) return '';
      return String(html)
        .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, '$1')
        .replace(/<img[^>]*>/gi, '')
        .replace(/<a[^>]*>(.*?)<\/\s*a>/gi, '$1')
        .replace(/&nbsp;/g, ' ')
        .replace(/<[^>]+>/g, '');
    },

    matchRule(text, rules) {
      if (!text || !rules || !rules.length) return false;
      for (const r of rules) {
        if (!r) continue;
        if (typeof r === 'string') {
          if (text.includes(r)) return true;
        } else if (r instanceof RegExp) {
          try {
            if (r.test(text)) return true;
          } catch (e) {
            console.warn('正则匹配失败:', r, e);
          }
        }
      }
      return false;
    },

    extractText(node) {
      if (!node) return '';
      if (typeof node === 'string') return node.trim();
      return (node.textContent || '').trim();
    },

    queryFirst(ele, selectors) {
      if (!ele || !selectors) return null;
      const list = Array.isArray(selectors) ? selectors : [selectors];
      for (const s of list) {
        const el = ele.querySelector(s);
        if (el) return el;
      }
      return null;
    },

    hideNode(node, hide) {
      if (!node) return;
      if (Array.isArray(node)) {
        node.forEach(n => this.hideNode(n, hide));
        return;
      }
      if (hide) {
        if (node.dataset && node.dataset.biliBlocker === 'hidden') return;
        node.style.display = 'none';
        if (node.dataset) node.dataset.biliBlocker = 'hidden';
      } else {
        if (node.dataset && node.dataset.biliBlocker !== 'hidden') return;
        node.style.display = '';
        if (node.dataset) delete node.dataset.biliBlocker;
      }
    },

    debounce(fn, wait = 150) {
      let t = null;
      return function (...args) {
        clearTimeout(t);
        t = setTimeout(() => fn.apply(this, args), wait);
      };
    },
  };

  // =========================================================================
  // 3. 屏蔽判定层
  // =========================================================================
  const Matcher = {
    // 用户名是否在白名单
    isWhitelist(username) {
      if (!username) return false;
      if (!ConfigStore.data.functionEnable || !ConfigStore.data.whitelistEnable) return false;
      return ConfigStore.data.whitelistArray.includes(username);
    },

    // 是否应屏蔽该用户（视频/评论场景）
    matchUsername(username, ctx = {}) {
      const { isComment, isLive, isPic } = ctx;
      const cfg = ConfigStore.data;
      if (!cfg.functionEnable || !username) return false;

      let enableCheck = false;
      if (isComment) {
        enableCheck = cfg.commentEnable;
      } else if (isLive) {
        enableCheck = cfg.liveEnable && cfg.usernameEnable;
      } else if (isPic) {
        enableCheck = cfg.picEnable && cfg.usernameEnable;
      } else {
        enableCheck = cfg.usernameEnable;
      }
      if (enableCheck && cfg.usernameArray.includes(username)) return true;
      return false;
    },

    // 是否应屏蔽该文本（视频标题/评论内容）
    matchText(text, ctx = {}) {
      const { isComment, isLive, isPic, sourceText } = ctx;
      const cfg = ConfigStore.data;
      if (!cfg.functionEnable || !text) return false;

      let enableCheck = false;
      let rules = [];
      if (isComment) {
        enableCheck = cfg.commentKeywordEnable;
        rules = cfg.commentArray;
      } else if (isLive) {
        enableCheck = cfg.liveEnable && cfg.keywordEnable;
        rules = cfg.keywordArray;
      } else if (isPic) {
        enableCheck = cfg.picEnable && cfg.keywordEnable;
        rules = cfg.keywordArray;
      } else {
        enableCheck = cfg.keywordEnable;
        rules = cfg.keywordArray;
      }
      if (!enableCheck) return false;

      // 关键字命中
      if (Utils.matchRule(text, rules)) return true;
      // 表情包场景：sourceText 是把表情转文字后的纯文本
      if (sourceText && sourceText !== text && Utils.matchRule(sourceText, rules)) return true;
      return false;
    },

    // 动态屏蔽判定
    matchDynamic({ titleText, contentText, repostText, repostUser }) {
      const cfg = ConfigStore.data;
      if (!cfg.functionEnable) return false;

      // 动态转发用户名
      if (cfg.dynamicVideo && repostUser && cfg.usernameArray.includes(repostUser)) {
        return true;
      }
      // 动态里的视频标题
      if (cfg.dynamicVideo && titleText && cfg.keywordEnable) {
        if (Utils.matchRule(titleText, cfg.keywordArray)) return true;
      }
      // 动态正文
      if (cfg.dynamicContent && contentText && cfg.commentKeywordEnable) {
        if (Utils.matchRule(contentText, cfg.commentArray)) return true;
      }
      // 转发动态正文
      if (cfg.dynamicContent && repostText && cfg.commentKeywordEnable) {
        if (Utils.matchRule(repostText, cfg.commentArray)) return true;
      }
      return false;
    },
  };

  // =========================================================================
  // 4. 页面规则（适配新版B站）
  //    每条规则：{ index, user, text, ctx }
  //    - index: 容器选择器（可多个备选）
  //    - user: 用户名节点选择器
  //    - text: 标题/文本节点选择器
  //    - ctx: 屏蔽场景标记
  // =========================================================================
  const PAGE_RULES = [
    // ---- 首页推荐 ----
    {
      urls: ['www.bilibili.com'],
      index: ['.bili-video-card', '.video-card-common', '.feed-card'],
      user: ['.bili-video-card__info--author', 'a.up', 'p.up', '.up-name'],
      text: ['.bili-video-card__info--tit', 'a.title', 'p.title'],
      ctx: {},
    },
    // ---- 视频页：右侧推荐 / 下方推荐 ----
    {
      urls: ['www.bilibili.com/video/', 'www.bilibili.com/bangumi/'],
      index: ['.recommend-video-card', '.video-page-card-small', '.rec-list li', '.video-card-reco'],
      user: ['.recommend-video-card__up', '.upname .name', '.upname', '.up-name', 'p.up', '.up'],
      text: ['.recommend-video-card__title', '.video-name', '.title', 'p.title'],
      ctx: {},
    },
    // ---- 搜索页：视频（新版：.bili-video-card） ----
    {
      urls: ['search.bilibili.com'],
      index: ['.bili-video-card', '.video-search-item', '.bui-video-card', '.video-item'],
      user: ['.bili-video-card__info--author', '.bui-video-card__nickname', '.up-name a', 'a.up-name'],
      text: ['.bili-video-card__info--tit', '.bui-video-card__title', '.video-name', 'a.title'],
      ctx: {},
    },
    // ---- 搜索页：直播（新版：.bili-live-card） ----
    {
      urls: ['search.bilibili.com'],
      index: ['.bili-live-card', '.live-room-item', '.live-user-item'],
      user: ['.bili-live-card__info--uname', '.bili-live-card__info--author', '.uname span', '.uname'],
      text: ['.bili-live-card__info--tit', '.item-title', '.room-title'],
      ctx: { isLive: true },
    },
    // ---- 首页：直播卡片（新版：.bili-live-card） ----
    {
      urls: ['www.bilibili.com'],
      index: ['.bili-live-card'],
      user: ['.bili-live-card__info--uname', '.bili-live-card__info--author'],
      text: ['.bili-live-card__info--tit'],
      ctx: { isLive: true },
    },
    // ---- 空间页：投稿视频（新版：.bili-video-card，无作者节点） ----
    {
      urls: ['space.bilibili.com'],
      index: ['.bili-video-card'],
      user: ['.bili-video-card__info--author', '.up-name'],
      text: ['.bili-video-card__title', '.bili-video-card__info--tit'],
      ctx: {},
    },
    // ---- 搜索页：相薄 ----
    {
      urls: ['search.bilibili.com'],
      index: ['.photo-item'],
      user: ['.up-name'],
      text: ['.title'],
      ctx: { isPic: true },
    },
    // ---- 直播页（新版 CSS Modules 类名带哈希，用 [class*=] 属性选择器） ----
    {
      urls: ['live.bilibili.com'],
      index: [
        'a[class*="Item_card-item"]',     // 分区页卡片（CSS Modules 带哈希）
        'a[href*="live.bilibili.com/"][class~="group"][class~="block"]', // 直播首页新版卡片（Tailwind 工具类）
        '[class*="live-room-card"]',      // 其他新版直播卡片
        '.room-card-wrapper',             // 旧版兼容
        '.ysly-room-ctnr li',
        'ul.list li',
        '.card-items li',
        '.live-rank-item',
      ],
      user: [
        '[class*="Item_nickName"]',       // 分区页用户名
        'span.min-w-0.truncate',          // 直播首页新版主播名
        '[class*="Item_uname"]',
        '.room-anchor > span',
        '.uname',
        'div.txt > p',
      ],
      text: [
        '[class*="Item_roomTitle"]',      // 分区页直播间标题
        'span[class*="text-14px"]',       // 直播首页新版标题
        '[class*="Item_title"]',
        '.room-title',
        '.room-name',
        'p.p2',
      ],
      ctx: { isLive: true },
    },
    // ---- 相薄区 ----
    {
      urls: ['h.bilibili.com'],
      index: ['.rank-list > div', '.canvas-card', '.content li'],
      user: ['.name', '.user-name', '.user-container a span'],
      text: ['.title', '.work-name', '.article-title a'],
      ctx: { isPic: true },
    },
    // ---- 频道 / 热门 ----
    {
      urls: ['www.bilibili.com/v/channel', 'www.bilibili.com/v/popular'],
      index: ['.rank-video-card', '.video-card', '.video-card-common'],
      user: ['.up-name', 'a.up'],
      text: ['.video-name', 'a.title', 'p.title'],
      ctx: {},
    },
    // ---- 专栏 ----
    {
      urls: ['www.bilibili.com/read'],
      index: ['.article-list li', '.article-card'],
      user: ['.nick-name', 'a.up'],
      text: ['.article-title', 'a.title'],
      ctx: {},
    },
  ];

  // 合并所有页面规则的卡片选择器，用于 observer 快速判断新增节点是否为卡片
  const CARD_SELECTOR_ALL = PAGE_RULES.flatMap(r => (Array.isArray(r.index) ? r.index : [r.index])).join(', ');

  // =========================================================================
  // 5. 屏蔽执行：对单条规则
  // =========================================================================
  function applyRuleToNode(node, rule) {
    if (!node) return;
    // 每次重新判定（内容/规则可能更新）
    const userNode = Utils.queryFirst(node, rule.user);
    const textNode = Utils.queryFirst(node, rule.text);

    let username = Utils.extractText(userNode);
    let textValue = Utils.extractText(textNode);

    // 表情转文字
    let sourceText = null;
    if (ConfigStore.data.convertEmojiEnable && textNode) {
      sourceText = Utils.convertEmojiToText(textNode.innerHTML);
      if (sourceText === textValue) sourceText = null;
    }

    let shouldHide = false;
    if (Matcher.isWhitelist(username)) {
      shouldHide = false;
    } else if (Matcher.matchUsername(username, rule.ctx) || Matcher.matchText(textValue, { ...rule.ctx, sourceText })) {
      shouldHide = true;
    }
    Utils.hideNode(resolveHideTarget(node), shouldHide);
  }

  // 找到卡片所在的外层占位壳（单子节点的包裹层），隐藏它避免网格留白
  // 例：搜索页 .bili-video-card → div.col_3...mb_x40；首页 .bili-video-card → .bili-feed-card / .feed-card
  function resolveHideTarget(node) {
    let target = node;
    for (let i = 0; i < 4; i++) {
      const p = target.parentElement;
      if (!p || p === document.body || p.children.length !== 1) break;
      target = p;
    }
    return target;
  }

  // 对一组选择器执行
  function applyRule(rule) {
    const selectors = Array.isArray(rule.index) ? rule.index : [rule.index];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      nodes.forEach(node => applyRuleToNode(node, rule));
    }
  }

  // =========================================================================
  // 6. 动态屏蔽
  // =========================================================================
  function applyDynamic() {
    const cfg = ConfigStore.data;
    if (!cfg.functionEnable) return;
    if (!(cfg.dynamicVideo || cfg.dynamicContent)) return;

    // t.bilibili.com / space.bilibili.com 动态页
    const cards = document.querySelectorAll([
      '.bili-dyn-list__items .bili-dyn-item',
      '.opus-modules',
      '.card',
      '.bili-dyn-item',
    ].join(','));
    cards.forEach(card => {
      if (card.dataset.biliBlockerDynamic === '1') return;
      card.dataset.biliBlockerDynamic = '1';

      // 标题（视频动态）
      const titleEl = Utils.queryFirst(card, ['.bili-dyn-card-video__title', '.title', '.dyn-card-opus__title']);
      const titleText = Utils.extractText(titleEl);

      // 正文
      const contentEl = Utils.queryFirst(card, [
        '.dyn-card-opus__title',
        '.opus-text',
        '.content-full',
        '.text',
        '.bili-rich-text',
      ]);
      let contentText = Utils.extractText(contentEl);
      let contentSource = null;
      if (cfg.convertEmojiEnable && contentEl) {
        contentSource = Utils.convertEmojiToText(contentEl.innerHTML);
        if (contentSource === contentText) contentSource = null;
      }

      // 转发块
      const repostEl = Utils.queryFirst(card, [
        '.repost',
        '.bili-dyn-item-fold',
        '.dyn-forward',
      ]);
      let repostText = Utils.extractText(repostEl);
      let repostSource = null;
      if (cfg.convertEmojiEnable && repostEl) {
        repostSource = Utils.convertEmojiToText(repostEl.innerHTML);
        if (repostSource === repostText) repostSource = null;
      }

      // 转发源用户名
      const repostUserEl = Utils.queryFirst(card, ['.repost .username', '.bili-dyn-item-fold__name']);
      const repostUser = Utils.extractText(repostUserEl);

      // 当前动态发布者
      const userEl = Utils.queryFirst(card, [
        '.bili-dyn-title__text',
        '.dyn-name',
        '.username',
        '.user .name',
      ]);
      const username = Utils.extractText(userEl);

      let shouldHide = false;
      if (Matcher.isWhitelist(username)) {
        shouldHide = false;
      } else {
        // 用户名黑名单
        if (cfg.dynamicVideo && username && cfg.usernameArray.includes(username)) {
          shouldHide = true;
        }
        if (!shouldHide) {
          shouldHide = Matcher.matchDynamic({
            titleText,
            contentText: contentSource || contentText,
            repostText: repostSource || repostText,
            repostUser,
          });
        }
      }
      Utils.hideNode(card, shouldHide);
    });
  }

  // =========================================================================
  // 7. 评论屏蔽（视频页 / 动态页 / 专栏 / 番剧）
  // =========================================================================
  function applyComments() {
    const cfg = ConfigStore.data;
    if (!cfg.functionEnable) return;
    if (!(cfg.commentEnable || cfg.commentKeywordEnable || cfg.showBlockUserBtnEnable || cfg.showBangBtnEnable)) return;

    // 主评论项（多套选择器备选）
    const rootSelectors = [
      '.reply-item',
      '.comment-list .list-item',
      '.bb-comment .comment-list .list-item',
      '.reply-list .reply-item',
    ];
    const rootItems = document.querySelectorAll(rootSelectors.join(','));
    rootItems.forEach(item => processCommentItem(item, false));

    // 子回复
    const replySelectors = [
      '.reply-item .sub-reply-list .sub-reply-item',
      '.comment-list .reply-item',
      '.reply-con .reply-item',
    ];
    const replyItems = document.querySelectorAll(replySelectors.join(','));
    replyItems.forEach(item => processCommentItem(item, true));
  }

  function processCommentItem(item, isReply) {
    if (!item) return;
    // 用户名
    const userSel = isReply
      ? ['.reply-content .user-name', '.reply-con .user a.name', '.sub-reply-user .user-name']
      : ['.user-name', '.con .user a.name', '.root-reply-container .user-name', '.reply-content .user-name'];
    const userEl = Utils.queryFirst(item, userSel);
    const username = Utils.extractText(userEl);

    // 文本
    const textSel = isReply
      ? ['.reply-content .reply-content-container', '.reply-con .text-con', '.sub-reply-content .reply-content']
      : ['.reply-content .reply-content-container', '.con p.text', '.root-reply .reply-content', '.text-con'];
    const textEl = Utils.queryFirst(item, textSel);
    let textValue = Utils.extractText(textEl);

    let sourceText = null;
    if (ConfigStore.data.convertEmojiEnable && textEl) {
      sourceText = Utils.convertEmojiToText(textEl.innerHTML);
      if (sourceText === textValue) sourceText = null;
    }

    let shouldHide = false;
    if (Matcher.isWhitelist(username)) {
      shouldHide = false;
    } else {
      if (Matcher.matchUsername(username, { isComment: true })) shouldHide = true;
      if (!shouldHide && Matcher.matchText(textValue || sourceText, { isComment: true, sourceText })) {
        shouldHide = true;
      }
    }
    Utils.hideNode(item, shouldHide);

    // 屏蔽按钮 / 爆炸按钮
    if (!shouldHide) {
      injectCommentButtons(item, username, textValue, isReply);
    }
  }

  function injectCommentButtons(item, username, text, isReply) {
    const cfg = ConfigStore.data;
    if (!(cfg.showBlockUserBtnEnable || cfg.showBangBtnEnable)) return;

    const btnContainerSel = isReply
      ? ['.sub-reply-operation', '.reply-con .operation', '.reply-info']
      : ['.reply-operation', '.con .operation', '.reply-info', '.comment-jump'];
    let btnContainer = Utils.queryFirst(item, btnContainerSel);
    if (!btnContainer) return;

    // 屏蔽用户按钮
    const blockBtnId = isReply ? 'bili_reply_block_btn' : 'bili_root_block_btn';
    if (cfg.showBlockUserBtnEnable && !btnContainer.querySelector('.' + blockBtnId)) {
      const btn = document.createElement('span');
      btn.className = blockBtnId + ' bili-blocker-btn';
      btn.textContent = '屏蔽';
      btn.title = '屏蔽该用户: ' + (username || '');
      btn.style.cssText = 'margin-left:8px;color:#00a1d6;cursor:pointer;font-size:12px;';
      btn.addEventListener('click', () => {
        if (username && confirm(`将用户「${username}」加入黑名单？`)) {
          ConfigStore.addRule('usernameArray', username);
          App.run();
        }
      });
      btnContainer.appendChild(btn);
    }

    // 爆炸按钮（拆分文本添加关键字）
    const bangBtnId = isReply ? 'bili_reply_bang_btn' : 'bili_root_bang_btn';
    if (cfg.showBangBtnEnable && !btnContainer.querySelector('.' + bangBtnId)) {
      const btn = document.createElement('span');
      btn.className = bangBtnId + ' bili-blocker-btn';
      btn.textContent = '爆炸';
      btn.title = '拆分并选择文本内容进行屏蔽';
      btn.style.cssText = 'margin-left:8px;color:#fb7299;cursor:pointer;font-size:12px;';
      btn.addEventListener('click', () => {
        const word = (text || '').trim();
        if (!word) return;
        const choice = prompt('选择要屏蔽的关键字（可手动编辑）：', word.slice(0, 30));
        if (choice && choice.trim()) {
          ConfigStore.addRule('commentArray', choice.trim());
          App.run();
        }
      });
      btnContainer.appendChild(btn);
    }
  }

  // =========================================================================
  // 8. 主控制
  // =========================================================================
  const App = {
    running: false,
    rafId: null,

    init() {
      // document-start 阶段：配置同步加载（GM_getValue 同步可用）
      ConfigStore.load();
      UI.injectStyles();
      UI.registerMenu();

      // 多标签页数据同步
      if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener(STORAGE_KEY, (name, oldValue, newValue, remote) => {
          if (remote && newValue) {
            ConfigStore.data = { ...DEFAULT_CONFIG, ...newValue };
            ConfigStore.data.keywordArray = ConfigStore._normalizeRules(ConfigStore.data.keywordArray);
            ConfigStore.data.commentArray = ConfigStore._normalizeRules(ConfigStore.data.commentArray);
            this.run();
          }
        });
      }

      // 早期观察：document-start 时 body 可能还不存在，先在 documentElement 上等
      if (document.body) {
        this._onBodyReady();
      } else {
        const earlyObs = new MutationObserver(() => {
          if (document.body) {
            earlyObs.disconnect();
            this._onBodyReady();
          }
        });
        earlyObs.observe(document.documentElement, { childList: true, subtree: false });
      }
    },

    // body 出现后：立即首次屏蔽 + 挂载 UI + 设置正式 observer
    _onBodyReady() {
      // 立即执行屏蔽（在浏览器首次渲染卡片前）
      this.run();
      // 挂载悬浮按钮和面板
      UI.createFloatingButton();
      // 设置正式 observer 监听后续 DOM 变更
      this._setupMainObserver();
    },

    _setupMainObserver() {
      let rafScheduled = false;
      const observer = new MutationObserver(mutations => {
        // 收集所有新增的元素节点，立即同步处理其中的卡片（防止渲染前闪现）
        const newCards = [];
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (node.nodeType !== 1) continue;
            // 节点本身是卡片 或 包含卡片
            if (this._isCard(node)) {
              newCards.push(node);
            } else if (node.querySelectorAll) {
              const cards = node.querySelectorAll(CARD_SELECTOR_ALL);
              if (cards.length) newCards.push(...cards);
            }
          }
        }
        // 同步立即处理新增卡片（microtask 内，渲染前）
        if (newCards.length) {
          for (const card of newCards) {
            this._processCardImmediate(card);
          }
        }
        // 用 rAF 合并触发一次完整 run（处理评论/动态等需要全局扫描的逻辑）
        if (!rafScheduled) {
          rafScheduled = true;
          requestAnimationFrame(() => {
            rafScheduled = false;
            this.run();
          });
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    },

    // 判断节点是否是卡片容器
    _isCard(node) {
      if (!node || !node.matches) return false;
      return node.matches(CARD_SELECTOR_ALL);
    },

    // 立即处理单个卡片（不等 run，防止闪现）
    _processCardImmediate(card) {
      if (!ConfigStore.data.functionEnable) return;
      // 找到匹配的页面规则
      const url = location.href;
      for (const rule of PAGE_RULES) {
        const matchUrl = rule.urls.some(u => url.indexOf(u) !== -1);
        if (!matchUrl) continue;
        const selectors = Array.isArray(rule.index) ? rule.index : [rule.index];
        if (selectors.some(s => card.matches(s))) {
          applyRuleToNode(card, rule);
          return;
        }
      }
    },

    // 执行一次完整屏蔽（扫描所有节点）
    run() {
      if (!ConfigStore.data.functionEnable) return;
      if (this.running) {
        // 已在运行，调度下一帧重跑
        if (!this.rafId) {
          this.rafId = requestAnimationFrame(() => {
            this.rafId = null;
            this.run();
          });
        }
        return;
      }
      this.running = true;
      try {
        const url = location.href;
        for (const rule of PAGE_RULES) {
          const matchUrl = rule.urls.some(u => url.indexOf(u) !== -1);
          if (!matchUrl) continue;
          applyRule(rule);
        }
        if (/(t|space|www)\.bilibili\.com/.test(url)) {
          applyDynamic();
        }
        applyComments();
      } catch (e) {
        console.error('[bilibili-blocker] run error:', e);
      } finally {
        this.running = false;
      }
    },
  };

  // =========================================================================
  // 9. UI：设置面板
  // =========================================================================
  const UI = {
    injectStyles() {
      const css = `
        #bili-blocker-fab {
          position: fixed; right: 16px; bottom: 16px; z-index: 100000;
          width: 40px; height: 40px; border-radius: 50%;
          background: #fb7299; color: #fff; font-size: 12px;
          display: flex; align-items: center; justify-content: center;
          cursor: pointer; opacity: 0.55; transition: opacity .2s;
          box-shadow: 0 2px 8px rgba(0,0,0,.2); user-select: none;
        }
        #bili-blocker-fab:hover { opacity: 1; }
        #bili-blocker-panel {
          position: fixed; right: 16px; bottom: 64px; z-index: 100001;
          width: 380px; max-height: 80vh; overflow: auto;
          background: #fff; border-radius: 8px; box-shadow: 0 4px 20px rgba(0,0,0,.15);
          font: 13px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
          color: #212121; padding: 12px 14px; display: none;
        }
        #bili-blocker-panel.show { display: block; }
        #bili-blocker-panel h3 { margin: 0 0 8px; font-size: 15px; color: #fb7299; }
        #bili-blocker-panel h4 { margin: 12px 0 6px; font-size: 13px; color: #555; border-bottom: 1px solid #eee; padding-bottom: 4px; }
        #bili-blocker-panel label { display: block; padding: 3px 0; cursor: pointer; }
        #bili-blocker-panel label.inline { display: inline-block; margin-right: 12px; }
        #bili-blocker-panel input[type=text] { width: 70%; padding: 4px 6px; border: 1px solid #ddd; border-radius: 4px; font-size: 12px; }
        #bili-blocker-panel button { padding: 4px 10px; border: none; border-radius: 4px; background: #fb7299; color: #fff; cursor: pointer; font-size: 12px; margin-left: 4px; }
        #bili-blocker-panel button.ghost { background: #eee; color: #555; }
        #bili-blocker-panel ul { list-style: none; padding: 0; margin: 4px 0; max-height: 110px; overflow: auto; border: 1px solid #eee; border-radius: 4px; }
        #bili-blocker-panel li { display: flex; justify-content: space-between; align-items: center; padding: 3px 6px; font-size: 12px; }
        #bili-blocker-panel li:hover { background: #f6f6f6; }
        #bili-blocker-panel li .del { color: #e53935; cursor: pointer; margin-left: 8px; }
        #bili-blocker-panel .row { display: flex; align-items: center; margin: 4px 0; }
        #bili-blocker-panel .close { position: absolute; top: 8px; right: 10px; cursor: pointer; color: #999; font-size: 16px; }
        #bili-blocker-panel .tip { font-size: 11px; color: #999; margin-top: 2px; }
      `;
      const style = document.createElement('style');
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
    },

    createFloatingButton() {
      const fab = () => {
        const btn = document.createElement('div');
        btn.id = 'bili-blocker-fab';
        btn.textContent = '屏蔽';
        btn.title = '点击打开哔哩哔哩屏蔽设置';
        btn.addEventListener('click', () => this.togglePanel());
        return btn;
      };
      const mount = () => {
        if (!document.body) { setTimeout(mount, 50); return; }
        document.body.appendChild(fab());
        this.createPanel();
      };
      mount();
    },

    createPanel() {
      const panel = document.createElement('div');
      panel.id = 'bili-blocker-panel';
      panel.innerHTML = `
        <span class="close" id="bili-blocker-close">×</span>
        <h3>哔哩哔哩屏蔽设置</h3>
        <h4>总开关</h4>
        <label><input type="checkbox" id="cb-functionEnable"> 启用屏蔽功能</label>
        <label><input type="checkbox" id="cb-whitelistEnable"> 启用白名单（白名单内容不会被屏蔽）</label>

        <h4>屏蔽视频/直播/相薄</h4>
        <label class="inline"><input type="checkbox" id="cb-usernameEnable"> 按用户名</label>
        <label class="inline"><input type="checkbox" id="cb-keywordEnable"> 按关键字/正则</label>
        <label class="inline"><input type="checkbox" id="cb-liveEnable"> 直播间</label>
        <label class="inline"><input type="checkbox" id="cb-picEnable"> 相薄</label>
        <label><input type="checkbox" id="cb-dynamicVideo"> 动态（按用户/视频标题）</label>

        <h4>屏蔽评论/回复</h4>
        <label class="inline"><input type="checkbox" id="cb-commentEnable"> 按用户名</label>
        <label class="inline"><input type="checkbox" id="cb-commentKeywordEnable"> 按关键字/正则</label>
        <label><input type="checkbox" id="cb-dynamicContent"> 动态正文（关键字）</label>
        <label class="inline"><input type="checkbox" id="cb-convertEmojiEnable"> 表情转文字</label>
        <label class="inline"><input type="checkbox" id="cb-showBlockUserBtnEnable"> 评论屏蔽按钮</label>
        <label class="inline"><input type="checkbox" id="cb-showBangBtnEnable"> 评论爆炸按钮</label>

        <h4>白名单（用户名）</h4>
        <div class="row">
          <input type="text" id="in-whitelist" placeholder="用户名，多个用逗号分隔">
          <button data-add="whitelistArray">+</button>
        </div>
        <ul data-list="whitelistArray"></ul>

        <h4>黑名单（用户名 / 粉丝勋章名）</h4>
        <div class="row">
          <input type="text" id="in-usernameArray" placeholder="用户名，多个用逗号分隔">
          <button data-add="usernameArray">+</button>
        </div>
        <ul data-list="usernameArray"></ul>

        <h4>视频关键字/正则</h4>
        <div class="row">
          <input type="text" id="in-keywordArray" placeholder="正则格式: /pattern/flags">
          <button data-add="keywordArray">+</button>
        </div>
        <div class="tip">关键字直接输入；正则使用 <code>/pattern/flags</code> 格式，如 <code>/广告.*推广/gi</code></div>
        <ul data-list="keywordArray"></ul>

        <h4>评论关键字/正则</h4>
        <div class="row">
          <input type="text" id="in-commentArray" placeholder="正则格式: /pattern/flags">
          <button data-add="commentArray">+</button>
        </div>
        <ul data-list="commentArray"></ul>

        <div class="row" style="margin-top:12px;">
          <button class="ghost" id="bili-blocker-export">导出配置</button>
          <button class="ghost" id="bili-blocker-import">导入配置</button>
          <button class="ghost" id="bili-blocker-clear" style="margin-left:auto;">清空全部</button>
        </div>
      `;
      document.body.appendChild(panel);

      panel.querySelector('#bili-blocker-close').addEventListener('click', () => this.togglePanel(false));

      // 复选框绑定
      const checkboxMap = {
        'cb-functionEnable': 'functionEnable',
        'cb-whitelistEnable': 'whitelistEnable',
        'cb-usernameEnable': 'usernameEnable',
        'cb-keywordEnable': 'keywordEnable',
        'cb-liveEnable': 'liveEnable',
        'cb-picEnable': 'picEnable',
        'cb-dynamicVideo': 'dynamicVideo',
        'cb-commentEnable': 'commentEnable',
        'cb-commentKeywordEnable': 'commentKeywordEnable',
        'cb-dynamicContent': 'dynamicContent',
        'cb-convertEmojiEnable': 'convertEmojiEnable',
        'cb-showBlockUserBtnEnable': 'showBlockUserBtnEnable',
        'cb-showBangBtnEnable': 'showBangBtnEnable',
      };
      Object.entries(checkboxMap).forEach(([id, key]) => {
        const cb = panel.querySelector('#' + id);
        cb.checked = !!ConfigStore.data[key];
        cb.addEventListener('change', () => {
          ConfigStore.set(key, cb.checked);
          App.run();
        });
      });

      // 输入框 + 添加按钮
      const fieldInputMap = {
        whitelistArray: 'in-whitelist',
        usernameArray: 'in-usernameArray',
        keywordArray: 'in-keywordArray',
        commentArray: 'in-commentArray',
      };
      Object.entries(fieldInputMap).forEach(([field, inputId]) => {
        const input = panel.querySelector('#' + inputId);
        const btn = panel.querySelector(`button[data-add="${field}"]`);
        const doAdd = () => {
          const v = input.value.trim();
          if (!v) return;
          if (ConfigStore.addRule(field, v)) {
            input.value = '';
            this.renderList(field);
            App.run();
          }
        };
        btn.addEventListener('click', doAdd);
        input.addEventListener('keydown', e => { if (e.key === 'Enter') doAdd(); });
      });

      // 列表渲染
      ['whitelistArray', 'usernameArray', 'keywordArray', 'commentArray'].forEach(f => this.renderList(f));

      // 导入/导出/清空
      panel.querySelector('#bili-blocker-export').addEventListener('click', () => this.exportConfig());
      panel.querySelector('#bili-blocker-import').addEventListener('click', () => this.importConfig());
      panel.querySelector('#bili-blocker-clear').addEventListener('click', () => {
        if (!confirm('确定清空全部规则与设置吗？此操作不可撤销。')) return;
        ConfigStore.data = { ...DEFAULT_CONFIG };
        ConfigStore.data.keywordArray = [];
        ConfigStore.data.commentArray = [];
        ConfigStore.save();
        this.refreshAll();
        App.run();
      });
    },

    renderList(field) {
      const panel = document.getElementById('bili-blocker-panel');
      if (!panel) return;
      const ul = panel.querySelector(`ul[data-list="${field}"]`);
      if (!ul) return;
      ul.innerHTML = '';
      const arr = ConfigStore.data[field] || [];
      arr.forEach(item => {
        const li = document.createElement('li');
        const text = item instanceof RegExp ? item.toString() : String(item);
        const span = document.createElement('span');
        span.textContent = text;
        span.title = text;
        span.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;';
        const del = document.createElement('span');
        del.className = 'del';
        del.textContent = '×';
        del.title = '删除';
        del.addEventListener('click', () => {
          ConfigStore.removeRule(field, text);
          this.renderList(field);
          App.run();
        });
        li.appendChild(span);
        li.appendChild(del);
        ul.appendChild(li);
      });
    },

    refreshAll() {
      const panel = document.getElementById('bili-blocker-panel');
      if (!panel) return;
      const map = {
        'cb-functionEnable': 'functionEnable',
        'cb-whitelistEnable': 'whitelistEnable',
        'cb-usernameEnable': 'usernameEnable',
        'cb-keywordEnable': 'keywordEnable',
        'cb-liveEnable': 'liveEnable',
        'cb-picEnable': 'picEnable',
        'cb-dynamicVideo': 'dynamicVideo',
        'cb-commentEnable': 'commentEnable',
        'cb-commentKeywordEnable': 'commentKeywordEnable',
        'cb-dynamicContent': 'dynamicContent',
        'cb-convertEmojiEnable': 'convertEmojiEnable',
        'cb-showBlockUserBtnEnable': 'showBlockUserBtnEnable',
        'cb-showBangBtnEnable': 'showBangBtnEnable',
      };
      Object.entries(map).forEach(([id, key]) => {
        const cb = panel.querySelector('#' + id);
        if (cb) cb.checked = !!ConfigStore.data[key];
      });
      ['whitelistArray', 'usernameArray', 'keywordArray', 'commentArray'].forEach(f => this.renderList(f));
    },

    togglePanel(force) {
      const panel = document.getElementById('bili-blocker-panel');
      if (!panel) return;
      const show = typeof force === 'boolean' ? force : panel.classList.contains('show') === false;
      panel.classList.toggle('show', show);
      if (show) this.refreshAll();
    },

    exportConfig() {
      const data = JSON.stringify(ConfigStore.data, (k, v) => v instanceof RegExp ? v.toString() : v, 2);
      const ta = document.createElement('textarea');
      ta.value = data;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); alert('配置已复制到剪贴板'); }
      catch (e) { prompt('请手动复制：', data); }
      document.body.removeChild(ta);
    },

    importConfig() {
      const txt = prompt('请粘贴配置 JSON：');
      if (!txt) return;
      try {
        const obj = JSON.parse(txt);
        ConfigStore.data = { ...DEFAULT_CONFIG, ...obj };
        ConfigStore.data.keywordArray = ConfigStore._normalizeRules(ConfigStore.data.keywordArray);
        ConfigStore.data.commentArray = ConfigStore._normalizeRules(ConfigStore.data.commentArray);
        ConfigStore.save();
        this.refreshAll();
        App.run();
        alert('导入成功');
      } catch (e) {
        alert('导入失败：' + e.message);
      }
    },

    registerMenu() {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('打开屏蔽设置', () => this.togglePanel(true));
        GM_registerMenuCommand('立即执行屏蔽', () => App.run());
      }
    },
  };

  // =========================================================================
  // 启动
  // =========================================================================
  App.init();
})();
