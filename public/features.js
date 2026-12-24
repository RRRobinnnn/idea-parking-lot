"use strict";

window.ParkingFeatures = (() => {
  const modeInstructions = {
    next: "根据我给出的背景和限制，建议一个最小、具体、能实际开始的下一步，并说明我需要准备什么。",
    questions: "请提出三个能帮我想清楚这个想法的问题。问题要具体、有区别，并留给我自己回答。",
    critique: "请指出这个想法最值得检验的两个假设。对每个假设，说明什么证据会支持它、什么证据会让我改变主意。",
  };
  const formats = { md: "text/markdown;charset=utf-8", txt: "text/plain;charset=utf-8",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  const bridge = () => window.webkit?.messageHandlers?.parking;
  const onLocalServer = () => location.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  let libraryLoading;
  let capture;

  function sections(card, includeOriginal) {
    const entries = [["想法", card.idea], ["来源", card.source], ["下一步", card.nextStep],
      ["标签", (card.tags || []).join("、")], ["讨论笔记", card.notes]];
    if (includeOriginal) entries.push(["原文", card.original]);
    return entries.filter(([, value]) => typeof value === "string" && value.trim());
  }

  function prompt(card, mode) {
    if (mode === "outline" && card?.idea?.trim()) return "请根据我选中的这些灵感写一份 Markdown 提纲，保留原有条件、数字和不同观点。根据主题选择合适的结构，例如访谈类想法可以整理成访谈提纲。把补充建议或待确认的问题标出来。\n\n" + card.idea;
    if (mode === "split" && card?.idea?.trim()) return "请整理下面的原话，保留原意、语气、数字、否定、条件和原语言。不同的想法分别列出；同一件事的步骤、理由和补充放在一起。如果只有一个想法，只写一条。\n\n" + card.idea;
    if (mode === "clean" && card?.idea?.trim()) return "请整理下面这段原话。补全标点，删去口头填充词和重复表达，保留原意、语气、数字、否定和条件。只输出整理后的正文。\n\n" + card.idea;
    if (!card?.idea?.trim() || !Object.hasOwn(modeInstructions, mode)) throw Error("请选择灵感和提示词用途。");
    return ["我正在思考下面这条灵感。", modeInstructions[mode],
      "请保留我写下的条件、数字和否定表述。背景不清楚时，先问我。",
      "", ...sections(card, false).map(([key, value]) => key + "：\n" + value)].join("\n\n");
  }

  async function copyPrompt(card, mode = "next") {
    const text = prompt(card, mode);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const field = document.createElement("textarea");
      field.value = text;
      field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
      (document.querySelector("dialog[open]") || document.body).append(field);
      const focused = document.activeElement;
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      focused?.focus({ preventScroll: true });
      if (!copied) {
        throw Error("请使用浏览器的复制功能。");
      }
    }
    return text;
  }

  async function loadWord() {
    if (window.docx) return window.docx;
    if (!libraryLoading) libraryLoading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/docx.js";
      script.onload = () => resolve(window.docx);
      script.onerror = () => { libraryLoading = null; script.remove(); reject(Error("Word 导出组件加载失败，请联网打开一次再试。")); };
      document.head.append(script);
    });
    return libraryLoading;
  }

  async function wordFile(cards, withOriginal) {
    const { Document, Paragraph, HeadingLevel, Packer, TextRun } = await loadWord();
    const paragraphs = [new Paragraph({ text: "灵感停车场", heading: HeadingLevel.TITLE })];
    for (const [index, card] of cards.entries()) {
      paragraphs.push(new Paragraph({ text: "灵感 " + (index + 1), heading: HeadingLevel.HEADING_1 }));
      for (const [label, value] of sections(card, withOriginal)) {
        paragraphs.push(new Paragraph({ children: [new TextRun({ text: label, bold: true, color: "47503B" })],
          spacing: { before: 140, after: 35 }, keepNext: true }));
        for (const line of value.split(/\r\n?|\n/)) {
          paragraphs.push(new Paragraph({ text: line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ""), spacing: { after: 60 } }));
        }
      }
    }
    const doc = new Document({ creator: "Idea Parking Lot", title: "灵感停车场",
      styles: { default: { document: { run: { font: { ascii: "Aptos", eastAsia: "等线" }, size: 22 } } } },
      sections: [{ children: paragraphs }] });
    return Packer.toBlob(doc);
  }

  function textFile(cards, format, withOriginal) {
    const markdown = format === "md";
    const heading = markdown ? "# 灵感停车场" : "灵感停车场";
    const entries = cards.map((card, i) => {
      const title = (markdown ? "## " : "") + "灵感 " + (i + 1);
      return [title, ...sections(card, withOriginal).map(([key, value]) =>
        markdown ? "### " + key + "\n\n" + value : key + "\n" + value)].join("\n\n");
    });
    return new Blob([[heading, ...entries].join("\n\n") + "\n"], { type: formats[format] });
  }

  async function exportIdeas(items, format, withOriginal = false, current = () => true) {
    if (!items?.length || !Object.hasOwn(formats, format)) throw Error("请选择灵感和导出格式。");
    const file = format === "docx" ? await wordFile(items, withOriginal) : textFile(items, format, withOriginal);
    return saveFile(file, "灵感停车场-" + items.length + "条." + format, current);
  }
  function exportOutline(text, current = () => true) {
    if (typeof text !== "string" || !text.trim()) throw Error("请先生成或填写提纲。");
    return saveFile(new Blob([text.trimEnd() + "\n"], {type:formats.md}), "灵感提纲.md", current);
  }
  async function saveFile(file, name, current) {
    if (!current()) throw Error("账号已变更，本次导出已取消。");
    if (bridge()) {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = () => reject(Error("无法读取导出内容。"));
        reader.readAsDataURL(file);
      });
      if (!current()) throw Error("账号已变更，本次导出已取消。");
      return await bridge().postMessage({ action: "saveFile", name, base64 });
    }
    const url = URL.createObjectURL(file);
    const link = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function local(action, data, owner, signal) {
    if (!onLocalServer() || !owner?.id || !owner.accountKey) throw Error("请先登录这台电脑上的工作区。");
    const response = await fetch("/api/local-ai/" + action, {method:"POST", credentials:"same-origin",
      headers:{"Content-Type":"application/json","X-Parking-User":String(owner.id),"X-Parking-Account":owner.accountKey},
      body:JSON.stringify(data), signal});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "本机服务未能完成操作。");
    return result;
  }

  async function models(provider, owner) {
    if (isCloud(provider)) return (await local("cloud-status", {provider}, owner)).models;
    if (bridge() && provider !== "builtin") return bridge().postMessage({action:"models",provider});
    const result = await local("models", {provider}, owner);
    return result.models;
  }
  const isCloud = provider => provider === "deepseek" || provider === "openai";
  function runAI(provider, model, mode, card, owner, connectionId) {
    const data = {provider, model, mode, card:{idea:card.idea || "", source:card.source || "", nextStep:card.nextStep || ""}};
    if (isCloud(provider)) data.connectionId = connectionId;
    return bridge() && !isCloud(provider) && provider !== "builtin" ? bridge().postMessage({action:"ai", ...data}) : local("run", data, owner);
  }

  const canRecord = () => !!bridge() || (onLocalServer() && !!navigator.mediaDevices?.getUserMedia && !!window.MediaRecorder);

  function stopTracks(job) {
    job.stream?.getTracks().forEach((track) => track.stop());
    clearTimeout(job.timer);
  }
  function cancelVoice() {
    const job = capture;
    capture = null;
    if (!job) return;
    job.abort.abort();
    if (job.recorder?.state === "recording") job.recorder.stop();
    stopTracks(job);
  }
  function voiceStop() {
    const job = capture;
    if (!job) return;
    if (!job.recorder) { cancelVoice(); return; }
    if (job.recorder.state === "recording") {
      job.recorder.stop();
      stopTracks(job);
    }
  }
  async function voiceStart(token, completed, status, owner) {
    if (capture) return;
    const job = {abort:new AbortController(), chunks:[]};
    capture = job;
    const stillCurrent = () => capture === job && window.parkingOwnerToken?.() === token;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (!stillCurrent()) { stream.getTracks().forEach((track) => track.stop()); return; }
      job.stream = stream;
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw Error("此浏览器没有可用的本地录音格式，请换用 Safari 或 Chrome。");
      job.recorder = new MediaRecorder(stream,{mimeType,audioBitsPerSecond:64000});
      job.recorder.ondataavailable = (e) => { if (e.data.size) job.chunks.push(e.data); };
      job.recorder.onerror = () => { if (stillCurrent()) { status("录音中断，请检查麦克风。"); cancelVoice(); } };
      job.recorder.onstop = async () => {
        stopTracks(job);
        if (!stillCurrent()) return;
        try {
          const blob = new Blob(job.chunks,{type:mimeType});
          if (!blob.size || blob.size > 4 * 1024 * 1024) throw Error("请录制一段不超过一分钟的语音。");
          status("正在本机转写…");
          const audio = await new Promise((resolve,reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(",")[1]);
            reader.onerror = () => reject(Error("读取录音失败。"));
            reader.readAsDataURL(blob);
          });
          if (!stillCurrent()) return;
          const {text} = await local("transcribe",{audio,mime:mimeType},owner,job.abort.signal);
          if (stillCurrent()) {
            if (completed(text) === false) window.prompt("输入框暂时不能接收这段文字。你可以先复制转写稿：", text);
            else status("转写已填入，可以保存或整理。");
          }
        } catch (e) { if (stillCurrent()) status(e.message || "本机转写失败。"); }
        finally { if (capture === job) capture = null; }
      };
      job.recorder.start();
      job.timer = setTimeout(voiceStop,55000);
      status("正在录音，松开结束。");
    } catch(e) {
      if (stillCurrent()) {
        status(e.name === "NotAllowedError" ? "请在浏览器中允许麦克风，或直接输入文字。" : (e.message || "无法开启麦克风。"));
        cancelVoice();
      }
    }
  }
  return { exportIdeas, exportOutline, copyPrompt, prompt, isNative: () => !!bridge(), canUseAI: () => !!bridge() || onLocalServer(),
    models, runAI, canRecord, voiceStart, voiceStop, cancelVoice, canDownloadModel:onLocalServer,
    canUseCloud:onLocalServer, isCloud,
    connection: (provider, owner) => local("cloud-status", {provider}, owner),
    connect: (provider, apiKey, owner) => local("cloud-connect", {provider, apiKey}, owner),
    disconnect: (provider, owner) => local("cloud-disconnect", {provider}, owner),
    managedStatus: owner => local("managed-status", {}, owner),
    managedInstall: owner => local("managed-install", {}, owner),
  };
})();
