// Burns CPU forever; the jail's time limit has to stop it.
int main(void) {
  volatile unsigned long long counter = 0;
  for (;;) counter++;
}
