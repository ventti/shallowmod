import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path('tools').resolve()))
from export_tags import export


def doc(path, tags, removed=None):
    fields = {'p': {'stringValue': path}, 's': {'integerValue': '0'},
              't': {'arrayValue': {'values': [{'stringValue': t} for t in tags]}}}
    if removed is not None:
        fields['r'] = {'arrayValue': {'values': [{'stringValue': t} for t in removed]}}
    return {'fields': fields}

class TagExportTest(unittest.TestCase):
    def test_empty_override_is_preserved(self):
        a, b = 'Protracker/A/a.mod', 'Protracker/B/b.mod'
        result = export([doc(a, []), doc(b, ['dark'])])
        self.assertEqual(result['tunes'], {a: {'0': []}, b: {'0': ['dark']}})
        self.assertEqual(export([doc(a, []), doc(b, [])], result)['tunes'][b], {'0': []})
        with self.assertRaises(ValueError): export([doc(a, [])], result)
    def test_delta_removals_round_trip_and_cannot_be_lost(self):
        path = 'Protracker/A/a.mod'
        result = export([doc(path, ['dark'], ['chiptune'])])
        self.assertEqual(result['tunes'][path], {'0': ['dark']})
        self.assertEqual(result['removed'][path], {'0': ['chiptune']})
        self.assertEqual(export([doc(path, ['dark'], [])], result)['removed'][path], {'0': []})
        with self.assertRaises(ValueError): export([doc(path, ['dark'])], result)
        with self.assertRaises(ValueError): export([doc(path, ['dark'], ['dark'])])
        with self.assertRaises(ValueError): export([doc(path, [], ['INVALID'])])
        self.assertEqual(len(export([doc(path, [], ['dark'] * 13)])['removed'][path]['0']), 13)
        with self.assertRaises(ValueError): export([doc(path, [], ['dark'] * 513)])

    def test_bad_paths_and_duplicates_are_rejected(self):
        for path in ('../test.mod', 'Protracker/A/../b.mod', 'Protracker//b.mod'):
            with self.assertRaises(ValueError): export([doc(path, [])])
        with self.assertRaises(ValueError): export([doc('Protracker/A/a.mod', []), doc('Protracker/A/a.mod', [])])
