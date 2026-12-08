import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildInterestTerms,
  normalizeForMatch,
  rankTopicsForYou,
  termMatches,
  titleKeywords,
} from "./forYouFeed.js";
import { ForumTopic } from "./forumTopic.js";

const topic = (topicId: number, title: string, lastActivity = topicId): ForumTopic => ({
  topicId,
  title,
  posterName: "x",
  lastPosterName: "y",
  replyCount: 0,
  lastActivity,
  raw: { id_topic: topicId },
});

describe("feed Para vos - normalización y matching", () => {
  it("normaliza acentos, mayúsculas y signos", () => {
    assert.equal(normalizeForMatch("¿Cómo uso Node.js?"), "como uso node js");
    assert.equal(normalizeForMatch("C++ y C#"), "c++ y c#");
  });

  it("matchea palabras completas, plurales y versiones", () => {
    assert.ok(termMatches("instalar python3 en linux", "python"));
    assert.ok(termMatches("configurar redes", "red"));
    assert.ok(termMatches("duda con node js", "node js"));
    assert.ok(termMatches("compilar c++ en windows", "c++"));
    assert.ok(!termMatches("aprender javascript", "java"));
    assert.ok(!termMatches("", "java"));
  });

  it("las palabras de títulos ignoran stopwords y números", () => {
    assert.deepEqual(titleKeywords("Ayuda: cómo configurar Kali en 2024"), ["configurar", "kali"]);
  });

  it("las skills pesan más que lo derivado de temas", () => {
    const terms = buildInterestTerms({
      skills: ["Docker"],
      savedTitles: ["Problema con nginx"],
      followedTitles: ["Kubernetes en producción"],
    });
    const weight = (t: string) => terms.find((x) => x.term === t)?.weight;
    assert.equal(weight("docker"), 3);
    assert.equal(weight("kubernetes"), 1.5);
    assert.equal(weight("nginx"), 1);
    // "problema" es stopword
    assert.equal(weight("problema"), undefined);
  });

  it("un término que viene de varias fuentes suma", () => {
    const terms = buildInterestTerms({ skills: ["Linux"], savedTitles: ["Linux server"], followedTitles: [] });
    const linux = terms.find((t) => t.term === "linux")!;
    assert.equal(linux.weight, 3.5);
    assert.equal(linux.source, "skill");
    assert.equal(linux.label, "Linux");
  });
});

describe("feed Para vos - ranking", () => {
  const topics = [
    topic(1, "Receta de empanadas", 100),
    topic(2, "Duda con Docker compose", 50),
    topic(3, "Docker y Python en Windows", 10),
    topic(4, "Python para principiantes", 90),
  ];

  it("sin intereses queda por actividad y no personalizado", () => {
    const r = rankTopicsForYou(topics, []);
    assert.equal(r.personalized, false);
    assert.deepEqual(r.items.map((i) => i.topic.topicId), [1, 4, 2, 3]);
  });

  it("ordena por puntaje y a igual puntaje por actividad; el resto al final", () => {
    const terms = buildInterestTerms({ skills: ["Docker", "Python"], savedTitles: [], followedTitles: [] });
    const r = rankTopicsForYou(topics, terms);
    assert.equal(r.personalized, true);
    assert.deepEqual(r.items.map((i) => i.topic.topicId), [3, 4, 2, 1]);
    assert.deepEqual(r.items[0].matches.sort(), ["Docker", "Python"]);
    assert.equal(r.items[3].score, 0);
  });

  it("includeRest=false filtra los temas sin coincidencias", () => {
    const terms = buildInterestTerms({ skills: ["Docker"], savedTitles: [], followedTitles: [] });
    const r = rankTopicsForYou(topics, terms, new Set(), { includeRest: false });
    assert.deepEqual(r.items.map((i) => i.topic.topicId), [2, 3]);
  });

  it("los temas que sigue reciben un bonus", () => {
    const r = rankTopicsForYou(topics, [], new Set([1]));
    assert.equal(r.personalized, true);
    assert.equal(r.items[0].topic.topicId, 1);
    assert.equal(r.items[0].score, 2);
  });
});
