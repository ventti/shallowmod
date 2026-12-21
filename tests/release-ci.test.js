import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';

const root = new URL('../', import.meta.url);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shallowmod-release-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', args, {cwd:dir, encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim();
  git('init','-b','main');
  git('config','user.name','Release test'); git('config','user.email','release@example.invalid');
  git('config','commit.gpgsign','false'); git('config','tag.gpgsign','false'); git('config','core.hooksPath','/dev/null');
  cpSync(new URL('.release-scripts',root),join(dir,'.release-scripts'),{recursive:true});
  mkdirSync(join(dir,'tools'));
  for (const file of ['prepare_release.sh','publish_release.sh']) cpSync(new URL(`tools/${file}`,root),join(dir,'tools',file));
  writeFileSync(join(dir,'.release.env'),"RELEASE_BRANCH_PATTERN='main'\nRELEASE_CHECK_COMMAND='true'\nRELEASE_CHANGELOG_THRESHOLD='minor'\nRELEASE_GITHUB_THRESHOLD='patch'\n");
  git('add','.'); git('commit','-m','chore: initialize');
  const output=join(dir,'.git','outputs'),state=join(dir,'.git','release-state');
  const run=()=>{
    writeFileSync(output,'');
    execFileSync('bash',['tools/prepare_release.sh',state],{cwd:dir,env:{...process.env,GITHUB_OUTPUT:output},stdio:'pipe'});
    return Object.fromEntries(readFileSync(output,'utf8').trim().split('\n').filter(Boolean).map(line=>line.split('=')));
  };
  return {dir,git,state,run};
}

test('first production release is v0.1.0 and reruns do not bump it',t=>{
  const {dir,git,state,run}=fixture(t),before=git('rev-parse','HEAD'),release=run();
  assert.equal(release.tag,'v0.1.0');assert.equal(release.sha,git('rev-parse','HEAD'));
  assert.notEqual(release.sha,before);assert.equal(git('log','-1','--format=%s'),'chore(release): v0.1.0');
  assert.equal(git('rev-parse','v0.1.0^{}'),release.sha);assert(existsSync(join(dir,'CHANGELOG.md')));
  assert(readFileSync(join(state,'notes.md'),'utf8').includes('initialize'));
  git('bundle','verify',join(state,'release.bundle'));assert.deepEqual(run(),{});
  git('reset','--hard',before);assert.deepEqual(run(),{},'an older commit already covered by a tag must not release again');
});

for (const [subject,version,changelog] of [
  ['fix: repair playback','v1.2.4',false],['feat: add playback mode','v1.3.0',true],
  ['fix!: replace playback interface','v2.0.0',true],['docs: clarify controls','v1.2.4',false],
]) {
  test(`production bump: ${subject}`,t=>{
    const {dir,git,state,run}=fixture(t);git('tag','v1.2.3');
    writeFileSync(join(dir,'change'),subject);git('add','change');git('commit','-m',subject);
    const before=git('rev-parse','HEAD'),release=run();
    assert.equal(release.tag,version);assert.equal(release.sha,git('rev-parse','HEAD'));
    assert.equal(release.sha!==before,changelog);assert.equal(existsSync(join(dir,'CHANGELOG.md')),changelog);
    assert.equal(git('rev-parse',`${version}^{}`),release.sha);
    assert(readFileSync(join(state,'notes.md'),'utf8').includes(subject.replace(/^[^:]+: /,'')));
    git('bundle','verify',join(state,'release.bundle'));
  });
}

test('failed checks never create a release',t=>{
  const {dir,git,state,run}=fixture(t);writeFileSync(join(dir,'.release.env'),"RELEASE_BRANCH_PATTERN='main'\nRELEASE_CHECK_COMMAND='false'\n");
  git('add','.release.env');git('commit','-m','ci: fail check');assert.throws(run);
  assert.equal(git('tag','--list'),'');assert.equal(existsSync(join(state,'release.bundle')),false);
});

test('publisher restores tested state, retries, and skips superseded builds',t=>{
  const {dir,git,state,run}=fixture(t),remote=join(dir,'.git','remote.git');
  execFileSync('git',['init','--bare','-b','main',remote],{stdio:'pipe'});
  git('remote','add','origin',remote);git('push','-u','origin','main');
  const before=git('rev-parse','HEAD'),release=run();
  const fake=join(dir,'.git','fake-bin'),calls=join(dir,'.git','gh-calls'),marker=join(dir,'.git','gh-created');mkdirSync(fake);
  writeFileSync(join(fake,'gh'),`#!/bin/sh\nprintf '%s\\n' "$*" >> "$GH_CALLS"\nif [ "$2" = view ]; then test -f "$GH_MARKER"; exit $?; fi\nif [ "$2" = create ]; then touch "$GH_MARKER"; fi\nexit 0\n`);chmodSync(join(fake,'gh'),0o755);
  const env={...process.env,PATH:`${fake}${delimiter}${process.env.PATH}`,GH_CALLS:calls,GH_MARKER:marker};
  const clone=join(dir,'.git','publisher');execFileSync('git',['clone',remote,clone],{stdio:'pipe'});
  const publish=()=>execFileSync('bash',['tools/publish_release.sh',state,release.tag,before,release.sha],{cwd:clone,env,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  publish();
  const remoteGit=(...args)=>execFileSync('git',['--git-dir',remote,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  assert.equal(remoteGit('rev-parse','refs/heads/main'),release.sha);
  assert.equal(remoteGit('rev-parse','refs/tags/v0.1.0^{}'),release.sha);
  assert.match(readFileSync(calls,'utf8'),/release create v0\.1\.0/);
  publish();assert.match(readFileSync(calls,'utf8'),/release edit v0\.1\.0/);
  // A later main commit must not be overwritten by a stale deployment.
  execFileSync('git',['config','user.name','Release test'],{cwd:clone});
  execFileSync('git',['config','user.email','release@example.invalid'],{cwd:clone});
  execFileSync('git',['config','commit.gpgsign','false'],{cwd:clone});
  execFileSync('git',['config','core.hooksPath','/dev/null'],{cwd:clone});
  execFileSync('git',['commit','--allow-empty','-m','feat: newer change'],{cwd:clone,stdio:'pipe'});
  execFileSync('git',['push','origin','main'],{cwd:clone,stdio:'pipe'});
  const current=remoteGit('rev-parse','refs/heads/main'),priorCalls=readFileSync(calls,'utf8');
  assert.match(publish(),/Newer main exists/);assert.equal(remoteGit('rev-parse','refs/heads/main'),current);
  assert.equal(readFileSync(calls,'utf8'),priorCalls);
});
