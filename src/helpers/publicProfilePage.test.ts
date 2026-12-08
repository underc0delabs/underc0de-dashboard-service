import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PUBLIC_USERNAME_PATTERN,
  renderPublicProfilePage,
} from "./publicProfilePage.js";
import { toPublicProfessionalProfile } from "../modules/users/core/domain/professionalProfile.js";

const base = {
  username: "neo",
  displayName: "Thomas Anderson",
  avatarUrl: "https://api.example.com/uploads/a.png",
  isPro: true,
  memberSince: "2024-03-01T00:00:00Z",
  professional: toPublicProfessionalProfile({
    headline: "Pentester",
    bio: "Rompo cosas",
    skills: ["Python", "<script>"],
    githubUrl: "https://github.com/neo",
    certifications: [{ name: "OSCP", issuer: "OffSec", year: 2023 }],
  }),
};
const opts = {
  pageUrl: "https://api.example.com/u/neo",
  deepLink: "underc0de://u/neo",
  appStoreUrl: "https://apps.apple.com/app/id1",
  playStoreUrl: null,
};

describe("página pública /u/<username>", () => {
  it("tiene meta OG y el contenido del perfil", () => {
    const html = renderPublicProfilePage(base, opts);
    assert.match(html, /<meta property="og:title" content="Thomas Anderson \(@neo\) · Underc0de"/);
    assert.match(html, /<meta property="og:description" content="Pentester · Rompo cosas"/);
    assert.match(html, /<meta property="og:image" content="https:\/\/api\.example\.com\/uploads\/a\.png"/);
    assert.match(html, /og:url" content="https:\/\/api\.example\.com\/u\/neo"/);
    assert.match(html, /href="underc0de:\/\/u\/neo"/);
    assert.match(html, /Descargar para iPhone/);
    assert.doesNotMatch(html, /Descargar para Android/);
    assert.match(html, /OSCP/);
    assert.match(html, /Miembro desde 2024/);
  });

  it("escapa todo lo que escribe el usuario", () => {
    const html = renderPublicProfilePage(
      { ...base, displayName: '"><img src=x onerror=alert(1)>' },
      opts,
    );
    assert.doesNotMatch(html, /<script>/);
    assert.doesNotMatch(html, /<img src=x/);
    assert.match(html, /&lt;script&gt;/);
  });

  it("no pone links que no sean http/https", () => {
    const professional = { ...base.professional, websiteUrl: "javascript:alert(1)" };
    const html = renderPublicProfilePage({ ...base, professional }, opts);
    assert.doesNotMatch(html, /javascript:/);
  });

  it("valida el username de la URL", () => {
    assert.ok(PUBLIC_USERNAME_PATTERN.test("Neo Ñandú_1.x"));
    assert.ok(!PUBLIC_USERNAME_PATTERN.test("neo/../x"));
    assert.ok(!PUBLIC_USERNAME_PATTERN.test("<b>"));
    assert.ok(!PUBLIC_USERNAME_PATTERN.test(""));
  });
});
