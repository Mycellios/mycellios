import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import publisher as p
from test_publisher import manifest, desktop_package


class EarlyAndroidTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = root = Path(tmp.name)
        self.config = dict(state=root/'state', desktopRoot=root/'desktop',
                           androidRoot=root, promotionLock=root/'lock')
        (root/'releases').mkdir()
        old = dict(version='0.3.47', versionCode=103047, revision='d'*40,
                   tree='e'*40, signerSha256=p.SIGNER)
        self.before = json.dumps(old).encode()
        (root/'latest.json').write_bytes(self.before)
        self.m = m = manifest()
        m.pop('source')
        m.pop('platforms')
        m['schema'] = 'mycellios-android-signing/1'
        self.tag = tag = 'android-signing-v0.3.48'
        api = 'https://api.github.com/repos/'+p.REPO
        self.release = dict(tag_name=tag, draft=False, prerelease=True,
                            author=dict(login='github-actions[bot]'), assets=[])
        self.data = {'android-build-input.apk': b'unsigned', 'android-build.json': b'{}'}
        for key in ('input','buildReceipt'):
            item = m['android'][key]
            payload = self.data[item['fileName']]
            item.update(bytes=len(payload), sha256=p.hashlib.sha256(payload).hexdigest())
            self.release['assets'].append(dict(name=item['fileName'], size=item['bytes'],
                                               digest='sha256:'+item['sha256']))
        self.jobs = [dict(name=n, conclusion='success') for n in
                     ('admit','ci','android / package','android-signing-input')]
        self.jobs.append(dict(name='macos / package', conclusion=None))
        self.run = dict(run_attempt=1, path='.github/workflows/installer-release.yml', head_branch='main',
                        event='push', head_repository=dict(full_name=p.REPO), head_sha=m['revision'])
        self.ref = dict(type='commit', sha=m['revision'])
        self.proof = dict(name="android-signing-proof-1-"+m['android']['input']['sha256']+'-'+m['android']['buildReceipt']['sha256'], expired=False)
        self.responses = {
            api+'/actions/runs/1/artifacts?per_page=100': dict(artifacts=[self.proof]),
            api+'/contents/config/agent-release.json?ref=main': desktop_package('0.3.48'),
            api+'/releases/tags/'+tag: self.release,
            f'https://github.com/{p.REPO}/releases/download/{tag}/android-signing.json': m,
            api+'/actions/runs/1': self.run,
            api+'/actions/runs/1/jobs?per_page=100': dict(jobs=self.jobs),
            api+'/git/ref/tags/'+tag: dict(object=self.ref),
            api+'/compare/'+m['revision']+'...main': dict(status='identical',base_commit=dict(commit=dict(tree=dict(sha=m['tree'])))),
            api+'/compare/'+old['revision']+'...'+m['revision']: dict(status='ahead',base_commit=dict(commit=dict(tree=dict(sha=old['tree'])))),
        }
        def lookup(url):
            if '/releases/tags/desktop-' in url:
                raise HTTPError(url,404,'pending',{},None)
            return self.responses[url]
        def fetch(url):
            import io
            return io.BytesIO(self.data[url.rsplit('/',1)[1]])
        def sign(cmd, **kwargs):
            self.apk.write_bytes(b'signed')
        self.apk = root/'state'/m['revision']/'signed'/'Mycellios-Android-0.3.48.apk'
        keys = root/'keys'
        keys.mkdir()
        for name in ['release.p12','password']:
            (keys/name).touch(mode=0o600)
        self.config.update(signerJar=root/'latest.json', signerJarSha256=p.digest(root/'latest.json'),
                           signingKeys=keys, signerImage='fixture')
        verified = ('Signer #1 certificate SHA-256 digest: '+p.SIGNER+'\n'
                    'Verified using v2 scheme (APK Signature Scheme v2): true\n'
                    'Verified using v3 scheme (APK Signature Scheme v3): true')
        self.enterContext(patch.object(p,'json_url',side_effect=lookup))
        self.enterContext(patch.object(p,'response',side_effect=fetch))
        self.enterContext(patch.object(p,'verify_android_web'))
        self.sign = self.enterContext(patch.object(p.subprocess,'run',side_effect=sign))
        self.verify = self.enterContext(patch.object(p.subprocess,'check_output',return_value=verified))
        self.probe = self.enterContext(patch.object(p,'probe_public'))

    def test_sign_before_mac_without_promoting_and_reuse_exact_bytes(self):
        p.once(self.config)
        p.once(self.config)
        folder = self.root/'releases'/'0.3.48'
        signed = folder/self.apk.name
        receipt = json.loads((folder/'android-signed.json').read_text())
        self.assertEqual(receipt['sha256'], p.digest(signed))
        self.assertEqual(receipt['revision'], self.m['revision'])
        self.assertEqual((self.root/'latest.json').read_bytes(), self.before)
        self.assertFalse((self.root/'desktop').exists())
        self.assertFalse((self.root/'state'/(self.m['revision']+'.json')).exists())
        # The full release rechecks both inputs before reusing the verified signature.
        a = self.m['android']
        stage = p.stage_inputs(self.root/'state', self.release, 'unused', self.m, [a['input'],a['buildReceipt']])
        self.assertEqual(p.qualified_apk(self.config, stage, self.m).read_bytes(), signed.read_bytes())
        self.assertEqual(self.verify.call_count, 2)
        self.sign.assert_called_once()

    def test_mac_retry_keeps_the_successful_android_proof(self):
        self.run['run_attempt'] = 2
        p.once(self.config)
        self.sign.assert_called_once()

    def test_failed_mac_does_not_block_a_qualified_android_job(self):
        self.jobs[-1]['conclusion'] = 'failure'
        self.run['conclusion'] = 'failure'
        p.once(self.config)
        self.sign.assert_called_once()
        self.assertEqual((self.root/'latest.json').read_bytes(), self.before)

    def test_release_cannot_substitute_another_apk_after_workflow_qualification(self):
        data = self.data['android-build-input.apk'] = b'replaced'
        sha = p.hashlib.sha256(data).hexdigest()
        self.m['android']['input'].update(sha256=sha, bytes=len(data))
        self.release['assets'][0].update(digest='sha256:'+sha, size=len(data))
        with self.assertRaisesRegex(ValueError, 'matching workflow receipt'):
            p.once(self.config)
        self.sign.assert_not_called()

    def test_incomplete_jobs_never_sign(self):
        for job in self.jobs[:4]:
            job['conclusion'] = None
            p.once(self.config)
            job['conclusion'] = 'success'
        self.run['conclusion'] = 'cancelled'
        p.once(self.config)
        self.sign.assert_not_called()

    def test_rejects_wrong_provenance_and_changed_inputs(self):
        for obj, key, value in [(self.proof,'name',self.proof['name'].replace('proof-1-', 'proof-2-')),(self.proof,'expired',True),
                                (self.run,'head_branch','feature'),(self.ref,'sha','f'*40),
                                (self.m,'tree','b'*40),(self.m['android'],'versionCode',1),
                                (self.release['assets'][0],'digest','sha256:'+'f'*64)]:
            with self.subTest(key=key), patch.dict(obj,{key:value}), self.assertRaises(ValueError):
                p.once(self.config)
        self.data['android-build-input.apk'] = b'tampered'
        with self.assertRaises(ValueError):
            p.once(self.config)
        self.sign.assert_not_called()

    def test_failed_probe_retries_without_signing_again(self):
        self.probe.side_effect = [ValueError('not visible'), None]
        with self.assertRaises(ValueError):
            p.once(self.config)
        p.once(self.config)
        self.sign.assert_called_once()
        self.assertEqual(self.probe.call_count, 2)

    def test_version_change_during_signing_keeps_apk_private(self):
        with patch.object(p,'current_desktop_version',side_effect=['0.3.48','0.3.49']):
            with self.assertRaises(ValueError):
                p.once(self.config)
        self.assertEqual(list((self.root/'releases').iterdir()), [])
