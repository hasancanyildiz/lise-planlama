from getpass import getpass

from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError

from accounts import NewAccount, add_user, duplicate_username
from database import SessionLocal


def main() -> int:
    username = input("Yönetici kullanıcı adı: ")
    password = getpass("Parola (en az 12 karakter): ")
    confirmation = getpass("Parolayı tekrar yaz: ")
    if password != confirmation:
        print("Parolalar eşleşmiyor.")
        return 1
    try:
        account = NewAccount(username=username, password=password)
    except ValidationError:
        print("Kullanıcı adı 3–50, parola 12–128 karakter olmalı.")
        return 1

    with SessionLocal() as db:
        try:
            add_user(db, account, "admin")
            db.commit()
        except IntegrityError as error:
            db.rollback()
            if duplicate_username(error):
                print("Bu kullanıcı adı zaten kullanılıyor.")
                return 1
            raise

    print("Yönetici hesabı oluşturuldu.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
