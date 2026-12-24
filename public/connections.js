"use strict";

// Only compare text from the current account. Shorter Chinese fragments help with compound words.
const relatedNotes = (() => {
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", {granularity:"word"}) : null;
  const common = new Set("这个 那个 什么 可以 自己 或者 有没有 能不能 为什么 想要 怎么 一条 一张 一个 一种 不同 一次 也是 不是 时候 记录 想法 起来 用来 一下 这样 这种 然后 感觉 我们 他们 如果 想到 今天 可能 some have from about into this that with your when want would what could how the and are you".split(" "));
  function terms(card) {
    const text = card.idea.slice(0, 1200).toLowerCase(), tokens = new Map();
    const add = (term, weight) => {
      if (term.length < 2 || common.has(term) || !/[\p{L}]/u.test(term)) return;
      if (weight > (tokens.get(term) || 0)) tokens.set(term,weight);
    };
    for (const tag of card.tags || []) add(tag.trim().toLowerCase(), 5);
    if (segmenter) {
      for (const {segment, isWordLike} of segmenter.segment(text)) {
        if (isWordLike) add(segment, segment.length > 2 ? 4 : 3);
      }
    } else {
      for (const word of text.match(/[a-z]{3,}/g) || []) add(word, 4);
    }
    for (const word of text.match(/\p{Script=Han}+/gu) || []) {
      for (let i = 0; i < word.length - 1; i++) add(word.slice(i,i+2), segmenter ? 1 : 3);
    }
    return tokens;
  }
  function index(items) {
    const notes = items.filter(c => !c.deleted && !c.archived);
    const byWord = new Map(), indexed = [];
    for (const note of notes) {
      const tokens = terms(note), text = note.idea.slice(0,1200).toLowerCase();
      indexed.push({note,tokens});
      for (const [word,weight] of tokens) {
        if (!byWord.has(word)) byWord.set(word, []);
        byWord.get(word).push({note,weight,inText:weight < 5 || text.includes(word)});
      }
    }
    function match(note, tokens = terms(note), earlier = false) {
      const scored = new Map(), text = note.idea.slice(0,1200).toLowerCase();
      for (const [word,weight] of tokens) {
        const hits = byWord.get(word);
        if (!hits || (hits.length > 36 && hits.length > indexed.length / 3 && weight < 5)) continue;
        for (const hit of hits.slice(0,60)) {
          if (hit.note.id === note.id || (earlier && hit.note.id >= note.id)) continue;
          const strength = weight + hit.weight;
          if (strength < 4) continue;
          const score = strength * (1 + 1 / hits.length);
          const entry = scored.get(hit.note) || {a:note, b:hit.note, word, score:0, best:0};
          const inText = hit.inText && (weight < 5 || text.includes(word));
          const reason = score + (inText ? 18 : 0);
          if (reason > entry.best) { entry.word = word; entry.best = reason; entry.inText = inText; }
          entry.score += score;
          scored.set(hit.note, entry);
        }
      }
      return [...scored.values()].sort((a,b) => b.score - a.score);
    }
    function pairs() {
      const result = [];
      for (const {note,tokens} of indexed) {
        const best = match(note,tokens,true)[0];
        if (best) result.push(best);
      }
      return result.sort((a,b) => b.score - a.score);
    }
    return {match, pairs};
  }
  function outline(items, word) {
    const lines = [word ? "# " + word + " · 灵感提纲" : "# 灵感提纲"];
    items.forEach((item,i) => {
      const [first,...rest] = item.idea.trim().split(/\r?\n/);
      const heading = first.length <= 42 ? first : Array.from(first).slice(0,35).join("") + "…";
      lines.push("", "## " + (i+1) + ". " + heading);
      if (heading !== first) lines.push("",item.idea.trim());
      else if (rest.length) lines.push("",rest.join("\n"));
      for (const [label,field] of [["来源","source"],["下一步","nextStep"],["笔记","notes"]]) {
        if (item[field]?.trim()) lines.push("", "- " + label + "：" + item[field].trim());
      }
    });
    return lines.join("\n");
  }
  return {index,outline};
})();
