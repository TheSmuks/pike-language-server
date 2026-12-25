//! The AutoDoc of C sources as JSON: file to XML. Reads the names of the
//! files, one per line, relative to the source tree given as the argument.
//! A file whose documentation is broken keeps what could be read of it.

int main(int argc, array(string) argv) {
  mapping(string:string) documentation = ([]);
  foreach ((Stdio.stdin->read() / "\n") - ({ "" }), string file) {
    string source = Stdio.read_file(combine_path(argv[1], file));
    object extracted = Tools.AutoDoc.CExtractor.extract(source, file, 0, Tools.AutoDoc.FLAG_KEEP_GOING);
    if (extracted) documentation[file] = extracted->xml();
  }
  write("%s", Standards.JSON.encode(documentation, Standards.JSON.ASCII_ONLY));
  return 0;
}
