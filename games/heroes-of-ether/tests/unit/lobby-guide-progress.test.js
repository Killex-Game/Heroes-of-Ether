"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto"), path = require("node:path");
const {temporary} = require("../temp");
const {ProfileStore} = require("../../src/server/profiles/profile-store");

test("Первый выбор имени включает экскурсию, завершение переживает перезапуск и смену ника", t => {
  const filePath = path.join(temporary(t,"effi-progress"),"profiles.json");
  const store = new ProfileStore({filePath}), {token, profile} = store.open();
  assert.throws(() => store.finishLobbyGuide(token,randomUUID()), /имя/);
  const details = {name:"Звездочёт",acceptedDocuments: require("../../public/shared/entry-documents").versions, expectedName:profile.name,gender:"unspecified",requestId:randomUUID()};
  assert.equal(store.setPersonal(token, details).profile.personal.guidePending,true);
  const resumed = new ProfileStore({filePath});
  assert.equal(resumed.view(resumed.find(token)).personal.guidePending,true);
  const requestId = randomUUID();
  resumed.finishLobbyGuide(token, requestId);
  const revision = resumed.find(token).revision;
  resumed.finishLobbyGuide(token, requestId);
  assert.equal(resumed.find(token).revision, revision);
  const again = new ProfileStore({filePath});
  assert.ok(!again.view(again.find(token)).personal.guidePending);
  assert.ok(!again.setPersonal(token,{...details, acceptedDocuments: require("../../public/shared/entry-documents").versions, expectedName:details.name, gender:"male",requestId:randomUUID()}).profile.personal.guidePending);
});

test("Старые профили впервые видят гайд и сохраняют завершение без повторной регистрации", () => {
  for (const personal of [undefined, {nameSet:true,gender:"unspecified",vkUrl:""}]) {
    const store = new ProfileStore(), {token} = store.open(), p = store.find(token);
    p.personal = personal;
    assert.equal(store.view(p).personal.guidePending, true);
    store.finishLobbyGuide(token, randomUUID());
    assert.ok(!store.view(store.find(token)).personal.guidePending);
    assert.equal(store.view(store.find(token)).personal.nameSet, !!personal);
    assert.ok(!store.setPersonal(token,{name:p.name,acceptedDocuments: require("../../public/shared/entry-documents").versions, expectedName:p.name,gender:"male",requestId:randomUUID()}).profile.personal.guidePending);
  }
});
