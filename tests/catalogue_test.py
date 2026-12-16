import importlib.util
import unittest
spec = importlib.util.spec_from_file_location('build_index', 'tools/build_index.py')
index = importlib.util.module_from_spec(spec)
spec.loader.exec_module(index)

class CatalogueTest(unittest.TestCase):
    def test_metadata_only_and_encoding(self):
        lines = ['12\tProtracker/A/x.mod\n', '13\tProtracker/A/B/a #%.MOD\n',
                 'bad\tProtracker/A/a.mod\n', '2\tOther/A/a.mod\n',
                 '3\tProtracker/../oops.mod\n', '4\tProtracker/A/x.xm\n']
        self.assertEqual(index.parse_catalogue(lines), [
            ('Protracker/A/B/a #%.MOD', 13), ('Protracker/A/x.mod', 12)])

if __name__ == '__main__': unittest.main()
